-- PARCELBRIDGE: Atomic Booking Cancellation RPC & Storage Bucket Policies (Hardened)
-- Migration: 202611250004_cancel_booking_and_storage.sql

-- Canonical Lock Order (matches reserve_delivery_slot in 0003):
--   1. public.parcels (FOR UPDATE)
--   2. public.delivery_bookings (FOR UPDATE)
--   3. public.delivery_slots (FOR UPDATE)
-- This guarantees reservation, rescheduling, and cancellation cannot deadlock.

CREATE OR REPLACE FUNCTION public.cancel_delivery_booking(
  p_booking_id UUID,
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_parcel_id UUID;
  v_parcel public.parcels%ROWTYPE;
  v_booking public.delivery_bookings%ROWTYPE;
  v_slot public.delivery_slots%ROWTYPE;
  v_restored_status TEXT;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT (
       session_user IN ('postgres', 'supabase_admin')
       AND NULLIF(pg_catalog.current_setting('request.jwt.claims', TRUE), '') IS NULL
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN_DIRECT_RPC_CALL';
  END IF;

  IF p_booking_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CANCELLATION_ARGUMENTS';
  END IF;

  -- Lookup trusted actor role & society from public.profiles
  SELECT * INTO v_actor FROM public.profiles WHERE id = p_actor_id;
  IF NOT FOUND OR NOT v_actor.is_active THEN
    RAISE EXCEPTION 'FORBIDDEN_ACTOR_NOT_FOUND';
  END IF;

  -- Non-locking lookup to obtain parcel_id so we can lock in canonical order
  SELECT parcel_id INTO v_parcel_id
  FROM public.delivery_bookings
  WHERE id = p_booking_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_NOT_FOUND';
  END IF;

  -- 1. Lock parcel first (canonical lock order step 1)
  SELECT * INTO v_parcel
  FROM public.parcels
  WHERE id = v_parcel_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PARCEL_NOT_FOUND';
  END IF;

  -- 2. Lock booking second (canonical lock order step 2)
  SELECT * INTO v_booking
  FROM public.delivery_bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_NOT_FOUND';
  END IF;

  -- Authorize actor via trusted profiles.role_code
  IF v_actor.role_code = 'customer' THEN
    IF v_booking.customer_id <> v_actor.id THEN
      RAISE EXCEPTION 'FORBIDDEN_BOOKING_ACCESS';
    END IF;
  ELSIF v_actor.role_code IN ('society_admin', 'hub_manager') THEN
    IF v_actor.society_id IS NULL OR v_actor.society_id <> v_parcel.society_id THEN
      RAISE EXCEPTION 'FORBIDDEN_BOOKING_ACCESS';
    END IF;
  ELSIF v_actor.role_code <> 'super_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN_BOOKING_ACCESS';
  END IF;

  IF v_booking.status <> 'confirmed' THEN
    RAISE EXCEPTION 'INVALID_BOOKING_STATE';
  END IF;

  -- Enforce valid cancellation state: parcel must still be in 'Delivery scheduled'
  -- (cannot cancel once Out for delivery, Delivered, Returned, Cancelled, etc.)
  IF v_parcel.current_status <> 'Delivery scheduled' THEN
    RAISE EXCEPTION 'PARCEL_NOT_CANCELLABLE';
  END IF;

  -- 3. Lock slot third (canonical lock order step 3)
  SELECT * INTO v_slot
  FROM public.delivery_slots
  WHERE id = v_booking.slot_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SLOT_NOT_AVAILABLE';
  END IF;

  IF v_slot.booked_count <= 0 THEN
    RAISE EXCEPTION 'SLOT_COUNTER_UNDERFLOW';
  END IF;

  UPDATE public.delivery_bookings
  SET status = 'cancelled',
      updated_at = pg_catalog.now()
  WHERE id = p_booking_id
    AND status = 'confirmed';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_BOOKING_STATE';
  END IF;

  UPDATE public.delivery_slots
  SET booked_count = booked_count - 1,
      updated_at = pg_catalog.now()
  WHERE id = v_booking.slot_id
    AND booked_count > 0;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SLOT_COUNTER_UNDERFLOW';
  END IF;

  -- Restore the most recent eligible pre-scheduling status (skipping intermediate reschedules)
  SELECT pe.previous_status INTO v_restored_status
  FROM public.parcel_events pe
  WHERE pe.parcel_id = v_booking.parcel_id
    AND pe.new_status = 'Delivery scheduled'
    AND pe.previous_status IN ('Stored', 'Ready for delivery', 'Delivery attempted')
  ORDER BY pe.created_at DESC, pe.id DESC
  LIMIT 1;

  v_restored_status := COALESCE(v_restored_status, 'Stored');

  UPDATE public.parcels
  SET current_status = v_restored_status,
      updated_at = pg_catalog.now()
  WHERE id = v_booking.parcel_id;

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
    v_booking.parcel_id,
    'Delivery scheduled',
    v_restored_status,
    v_actor.id,
    v_actor.role_code,
    v_slot.slot_date::TEXT,
    'Delivery booking cancelled; slot capacity released'
  );

  RETURN jsonb_build_object(
    'id', v_booking.id,
    'parcel_id', v_booking.parcel_id,
    'slot_id', v_booking.slot_id,
    'status', 'cancelled'
  );
END;
$$;

DROP FUNCTION IF EXISTS public.cancel_delivery_booking(UUID, UUID, BOOLEAN);

REVOKE ALL ON FUNCTION public.cancel_delivery_booking(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_delivery_booking(UUID, UUID) TO service_role;

-- ============================================================================
-- Supabase Storage Bucket & Parcel-Scoped Tenant Isolation Policies
-- ============================================================================
-- Required object key format: parcels/<parcel_uuid>/<filename>
INSERT INTO storage.buckets (id, name, public)
VALUES ('parcel-proofs', 'parcel-proofs', FALSE)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.can_access_parcel_proof(object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, pg_temp
AS $$
DECLARE
  v_profile_id UUID;
  v_actor public.profiles%ROWTYPE;
  v_parts TEXT[];
  v_filename TEXT;
  v_parcel_id UUID;
  v_parcel public.parcels%ROWTYPE;
BEGIN
  -- 1. Resolve authenticated user's application profile and require is_active = TRUE
  v_profile_id := public.current_profile_id();
  IF v_profile_id IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT * INTO v_actor
  FROM public.profiles
  WHERE id = v_profile_id
    AND is_active = TRUE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 2. Validate exact object path format: parcels/<parcel_uuid>/<filename>
  IF object_name IS NULL OR pg_catalog.length(pg_catalog.btrim(object_name)) = 0 THEN
    RETURN FALSE;
  END IF;

  IF object_name !~* '^parcels/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/\\]+$' THEN
    RETURN FALSE;
  END IF;

  v_parts := storage.foldername(object_name);
  IF v_parts IS NULL OR pg_catalog.array_length(v_parts, 1) <> 2 THEN
    RETURN FALSE;
  END IF;

  IF v_parts[1] <> 'parcels' THEN
    RETURN FALSE;
  END IF;

  IF v_parts[2] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN FALSE;
  END IF;

  v_filename := storage.filename(object_name);
  IF v_filename IS NULL OR v_filename IN ('', '.', '..') THEN
    RETURN FALSE;
  END IF;

  v_parcel_id := v_parts[2]::UUID;

  SELECT * INTO v_parcel FROM public.parcels WHERE id = v_parcel_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 3. Enforce role-scoped tenant authorization
  IF public.is_super_admin() THEN
    RETURN TRUE;
  END IF;

  IF public.is_society_staff_of(v_parcel.society_id) THEN
    RETURN TRUE;
  END IF;

  IF public.current_role_code() = 'delivery_personnel' AND public.is_driver_assigned_to_parcel(v_parcel.id) THEN
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_parcel_proof(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_parcel_proof(TEXT) TO authenticated, service_role;

DROP POLICY IF EXISTS parcel_proofs_staff_upload ON storage.objects;
CREATE POLICY parcel_proofs_staff_upload ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'parcel-proofs'
    AND public.current_role_code() IN ('super_admin', 'society_admin', 'hub_manager', 'delivery_personnel')
    AND public.can_access_parcel_proof(name)
  );

DROP POLICY IF EXISTS parcel_proofs_authorized_read ON storage.objects;
CREATE POLICY parcel_proofs_authorized_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'parcel-proofs'
    AND public.can_access_parcel_proof(name)
  );
