-- PARCELBRIDGE: Atomic Scheduling Transactions & Updated-At Triggers (Hardened)
-- Migration: 202611250003_atomic_scheduling_and_triggers.sql
-- Prerequisites: 202611250001_initial_schema.sql and 202611250002_rls_policies.sql
-- Safe to re-run idempotently (CREATE OR REPLACE FUNCTION / DROP TRIGGER IF EXISTS / IF NOT EXISTS).

-- ============================================================================
-- 1. Automatic updated_at Trigger (SECURITY INVOKER, Safe search_path)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO authenticated, service_role;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'societies', 'parcel_hubs', 'profiles', 'courier_partners',
    'business_partners', 'delivery_personnel', 'parcels',
    'delivery_slots', 'delivery_bookings', 'delivery_assignments',
    'return_requests', 'support_tickets'
  ]
  LOOP
    EXECUTE format('
      DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;
      CREATE TRIGGER trg_%I_updated_at
        BEFORE UPDATE ON public.%I
        FOR EACH ROW
        EXECUTE FUNCTION public.set_updated_at();
    ', t, t, t, t);
  END LOOP;
END;
$$;

-- Ensure unique partial index enforcing one active confirmed booking per parcel exists
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_booking_per_parcel
  ON public.delivery_bookings(parcel_id)
  WHERE status = 'confirmed';

-- ============================================================================
-- 2. Atomic Delivery Slot Reservation & Rescheduling
-- ============================================================================
-- Canonical Lock Order (shared with cancel_delivery_booking in 0004):
--   1. public.parcels (FOR UPDATE)
--   2. public.delivery_bookings (FOR UPDATE)
--   3. public.delivery_slots (ORDER BY id FOR UPDATE)
--
-- Trusted Actor Attribution:
--   p_actor_id (defaults to p_customer_id) is looked up in public.profiles.
--   Role & society scope are read from public.profiles (never trusted from caller).

CREATE OR REPLACE FUNCTION public.reserve_delivery_slot(
  p_parcel_id UUID,
  p_customer_id UUID,
  p_slot_id UUID,
  p_instructions TEXT DEFAULT NULL,
  p_actor_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor_id UUID := COALESCE(p_actor_id, p_customer_id);
  v_actor public.profiles%ROWTYPE;
  v_parcel public.parcels%ROWTYPE;
  v_slot public.delivery_slots%ROWTYPE;
  v_old_slot public.delivery_slots%ROWTYPE;
  v_existing_booking public.delivery_bookings%ROWTYPE;
  v_has_existing BOOLEAN := FALSE;
  v_same_slot BOOLEAN := FALSE;
  v_lock_id UUID;
  v_booking_id UUID;
  v_reschedule_count INTEGER := 0;
  v_new_booked_count INTEGER;
  v_slot_start_utc TIMESTAMPTZ;
  v_slot_end_utc TIMESTAMPTZ;
  v_notes TEXT;
BEGIN
  -- Inside SECURITY DEFINER (owned by postgres), auth.role() reflects the PostgREST JWT role.
  -- Direct DB maintenance has session_user IN ('postgres','supabase_admin') and no JWT claims.
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT (
       session_user IN ('postgres', 'supabase_admin')
       AND NULLIF(pg_catalog.current_setting('request.jwt.claims', TRUE), '') IS NULL
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN_DIRECT_RPC_CALL';
  END IF;

  IF p_parcel_id IS NULL OR p_customer_id IS NULL OR p_slot_id IS NULL OR v_actor_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_RESERVATION_ARGUMENTS';
  END IF;

  -- Lookup trusted actor profile & role from database
  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = v_actor_id;

  IF NOT FOUND OR NOT v_actor.is_active THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTOR_NOT_FOUND';
  END IF;

  -- 1. Lock parcel row first (canonical lock order step 1)
  SELECT * INTO v_parcel
  FROM public.parcels
  WHERE id = p_parcel_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARCEL_NOT_FOUND';
  END IF;

  IF v_parcel.customer_id <> p_customer_id THEN
    RAISE EXCEPTION 'FORBIDDEN_PARCEL_ACCESS';
  END IF;

  -- Authorize actor against parcel ownership / society scope
  IF v_actor.role_code = 'customer' THEN
    IF v_actor.id <> v_parcel.customer_id THEN
      RAISE EXCEPTION 'FORBIDDEN_PARCEL_ACCESS';
    END IF;
  ELSIF v_actor.role_code IN ('society_admin', 'hub_manager') THEN
    IF v_actor.society_id IS NULL OR v_actor.society_id <> v_parcel.society_id THEN
      RAISE EXCEPTION 'FORBIDDEN_SOCIETY_SCOPE';
    END IF;
  ELSIF v_actor.role_code <> 'super_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTOR_ROLE';
  END IF;

  IF v_parcel.current_status NOT IN ('Stored', 'Ready for delivery', 'Delivery attempted', 'Delivery scheduled') THEN
    RAISE EXCEPTION 'PARCEL_NOT_ELIGIBLE_FOR_SCHEDULING';
  END IF;

  -- 2. Lock any existing active confirmed booking for this parcel (canonical lock order step 2)
  SELECT * INTO v_existing_booking
  FROM public.delivery_bookings
  WHERE parcel_id = p_parcel_id
    AND status = 'confirmed'
  FOR UPDATE;

  v_has_existing := FOUND;
  IF v_has_existing THEN
    v_same_slot := (v_existing_booking.slot_id = p_slot_id);
    v_reschedule_count := COALESCE(v_existing_booking.reschedule_count, 0) + 1;
  END IF;

  -- 3. Lock target (and old, if different) slot rows in ascending UUID order (canonical lock order step 3)
  IF v_has_existing AND NOT v_same_slot THEN
    FOR v_lock_id IN
      SELECT id FROM public.delivery_slots
      WHERE id IN (v_existing_booking.slot_id, p_slot_id)
      ORDER BY id
      FOR UPDATE
    LOOP
      -- rows locked in ascending UUID order
    END LOOP;

    SELECT * INTO v_old_slot FROM public.delivery_slots WHERE id = v_existing_booking.slot_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OLD_SLOT_NOT_FOUND';
    END IF;
    SELECT * INTO v_slot FROM public.delivery_slots WHERE id = p_slot_id;
  ELSE
    SELECT * INTO v_slot
    FROM public.delivery_slots
    WHERE id = p_slot_id
    FOR UPDATE;
  END IF;

  IF NOT FOUND OR NOT v_slot.is_active THEN
    RAISE EXCEPTION 'SLOT_NOT_AVAILABLE';
  END IF;

  IF v_slot.society_id <> v_parcel.society_id OR v_slot.hub_id <> v_parcel.hub_id THEN
    RAISE EXCEPTION 'SLOT_HUB_SOCIETY_MISMATCH';
  END IF;

  IF v_slot.end_time <= v_slot.start_time THEN
    RAISE EXCEPTION 'INVALID_SLOT_TIME_RANGE';
  END IF;

  -- 4. Validate IANA timezone and reject slots whose start or end time has passed
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_slot.timezone) THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE';
  END IF;

  v_slot_start_utc := (v_slot.slot_date + v_slot.start_time) AT TIME ZONE v_slot.timezone;
  v_slot_end_utc := (v_slot.slot_date + v_slot.end_time) AT TIME ZONE v_slot.timezone;
  IF v_slot_start_utc <= pg_catalog.now() OR v_slot_end_utc <= pg_catalog.now() THEN
    RAISE EXCEPTION 'SLOT_EXPIRED';
  END IF;

  -- 5. Capacity & counter integrity checks
  IF v_same_slot THEN
    IF v_slot.booked_count <= 0 THEN
      RAISE EXCEPTION 'SLOT_COUNTER_UNDERFLOW';
    END IF;
    v_new_booked_count := v_slot.booked_count;
  ELSE
    IF v_slot.booked_count >= v_slot.max_capacity THEN
      RAISE EXCEPTION 'SLOT_CAPACITY_FULL';
    END IF;
    v_new_booked_count := v_slot.booked_count + 1;
  END IF;

  -- 6. Release old booking & decrement old slot counter (guarded against underflow)
  IF v_has_existing THEN
    IF NOT v_same_slot THEN
      IF v_old_slot.booked_count <= 0 THEN
        RAISE EXCEPTION 'SLOT_COUNTER_UNDERFLOW';
      END IF;

      UPDATE public.delivery_slots
      SET booked_count = booked_count - 1,
          updated_at = pg_catalog.now()
      WHERE id = v_old_slot.id
        AND booked_count > 0;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'SLOT_COUNTER_UNDERFLOW';
      END IF;
    END IF;

    UPDATE public.delivery_bookings
    SET status = 'rescheduled',
        updated_at = pg_catalog.now()
    WHERE id = v_existing_booking.id
      AND status = 'confirmed';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BOOKING_STATE_CONFLICT';
    END IF;
  END IF;

  -- 7. Increment target slot capacity if moving to a new slot
  IF NOT v_same_slot THEN
    UPDATE public.delivery_slots
    SET booked_count = booked_count + 1,
        updated_at = pg_catalog.now()
    WHERE id = p_slot_id
      AND booked_count < max_capacity;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SLOT_CAPACITY_FULL';
    END IF;
  END IF;

  -- 8. Insert new confirmed booking
  INSERT INTO public.delivery_bookings (
    parcel_id,
    customer_id,
    slot_id,
    status,
    delivery_instructions,
    reschedule_count,
    is_demo
  )
  VALUES (
    p_parcel_id,
    p_customer_id,
    p_slot_id,
    'confirmed',
    p_instructions,
    v_reschedule_count,
    v_parcel.is_demo
  )
  RETURNING id INTO v_booking_id;

  -- 9. Keep parcel status and immutable audit event consistent (trusted actor attribution)
  UPDATE public.parcels
  SET current_status = 'Delivery scheduled',
      updated_at = pg_catalog.now()
  WHERE id = p_parcel_id;

  v_notes := CASE
    WHEN v_has_existing THEN 'Delivery slot rescheduled atomically'
    ELSE 'Delivery slot reserved atomically'
  END;

  INSERT INTO public.parcel_events (
    parcel_id,
    previous_status,
    new_status,
    actor_id,
    actor_role,
    location,
    notes
  )
  VALUES (
    p_parcel_id,
    v_parcel.current_status,
    'Delivery scheduled',
    v_actor.id,
    v_actor.role_code,
    v_slot.slot_date::TEXT,
    v_notes
  );

  RETURN jsonb_build_object(
    'booking_id', v_booking_id,
    'slot_id', p_slot_id,
    'reschedule_count', v_reschedule_count,
    'remaining_capacity', v_slot.max_capacity - v_new_booked_count
  );
END;
$$;

-- Drop old 4-argument overload if present so only the 5-argument signature exists
DROP FUNCTION IF EXISTS public.reserve_delivery_slot(UUID, UUID, UUID, TEXT);

-- Revoke all default/client EXECUTE permissions; only backend service_role may execute
REVOKE ALL ON FUNCTION public.reserve_delivery_slot(UUID, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_delivery_slot(UUID, UUID, UUID, TEXT, UUID) TO service_role;
