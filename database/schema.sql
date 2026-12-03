-- PARCELBRIDGE: Initial Normalized PostgreSQL Schema
-- Migration: 202611250001_initial_schema.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Roles
CREATE TABLE IF NOT EXISTS public.roles (
  id SMALLSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN (
    'super_admin',
    'society_admin',
    'hub_manager',
    'delivery_personnel',
    'customer',
    'business_partner'
  )),
  name TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.roles (code, name, description) VALUES
  ('super_admin', 'Super Administrator', 'Full platform governance across all societies, hubs, users, and partners'),
  ('society_admin', 'Residential Society Administrator', 'Manages residential units, society hubs, and resident parcels'),
  ('hub_manager', 'Parcel Hub Manager', 'Manages hub intake, QR scanning, storage racks, and dispatch'),
  ('delivery_personnel', 'Delivery Personnel', 'Executes assigned last-mile deliveries and OTP handovers'),
  ('customer', 'Registered Customer', 'Tracks incoming parcels, books delivery slots, and confirms OTP'),
  ('business_partner', 'Business/Logistics Partner', 'Submits partnership applications and accesses partner webhook APIs')
ON CONFLICT (code) DO NOTHING;

-- 2. Societies
CREATE TABLE IF NOT EXISTS public.societies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  address_line1 TEXT NOT NULL,
  address_line2 TEXT,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'India',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  total_units INTEGER NOT NULL DEFAULT 0 CHECK (total_units >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Residential Units
CREATE TABLE IF NOT EXISTS public.residential_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id UUID NOT NULL REFERENCES public.societies(id) ON DELETE CASCADE,
  tower_block TEXT,
  unit_number TEXT NOT NULL,
  floor_number INTEGER,
  is_occupied BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (society_id, tower_block, unit_number)
);

-- 4. Parcel Hubs
CREATE TABLE IF NOT EXISTS public.parcel_hubs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id UUID REFERENCES public.societies(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  location_description TEXT,
  capacity INTEGER NOT NULL DEFAULT 500 CHECK (capacity > 0),
  current_occupancy INTEGER NOT NULL DEFAULT 0 CHECK (current_occupancy >= 0),
  operating_hours TEXT NOT NULL DEFAULT '07:00 - 22:00',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Profiles (Linked to auth.users or standalone app auth)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  full_name TEXT NOT NULL,
  phone TEXT,
  role_code TEXT NOT NULL DEFAULT 'customer' REFERENCES public.roles(code),
  society_id UUID REFERENCES public.societies(id) ON DELETE SET NULL,
  unit_id UUID REFERENCES public.residential_units(id) ON DELETE SET NULL,
  flat_number TEXT,
  avatar_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Courier Partners
CREATE TABLE IF NOT EXISTS public.courier_partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  integration_status TEXT NOT NULL DEFAULT 'planned' CHECK (integration_status IN ('planned', 'sandbox', 'active', 'paused')),
  webhook_endpoint TEXT,
  webhook_secret_hash TEXT,
  api_key_prefix TEXT,
  supported_regions TEXT[] DEFAULT ARRAY['India'],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Business Partners (Partnership Enquiries & Portal Accounts)
CREATE TABLE IF NOT EXISTS public.business_partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  partner_type TEXT NOT NULL CHECK (partner_type IN (
    'ecommerce',
    'courier',
    'logistics_operator',
    'property_management',
    'residential_society'
  )),
  contact_name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  website_url TEXT,
  monthly_parcel_volume INTEGER DEFAULT 0 CHECK (monthly_parcel_volume >= 0),
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'sandbox_enabled')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Delivery Personnel
CREATE TABLE IF NOT EXISTS public.delivery_personnel (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  hub_id UUID REFERENCES public.parcel_hubs(id) ON DELETE SET NULL,
  employee_code TEXT NOT NULL UNIQUE,
  vehicle_type TEXT NOT NULL DEFAULT 'ev_scooter',
  shift_start TIME NOT NULL DEFAULT '08:00:00',
  shift_end TIME NOT NULL DEFAULT '20:00:00',
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  active_deliveries_count INTEGER NOT NULL DEFAULT 0 CHECK (active_deliveries_count >= 0),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Parcels
CREATE TABLE IF NOT EXISTS public.parcels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  internal_parcel_code TEXT NOT NULL UNIQUE,
  external_tracking_id TEXT NOT NULL,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  society_id UUID NOT NULL REFERENCES public.societies(id) ON DELETE RESTRICT,
  unit_id UUID REFERENCES public.residential_units(id) ON DELETE SET NULL,
  hub_id UUID NOT NULL REFERENCES public.parcel_hubs(id) ON DELETE RESTRICT,
  courier_partner_id UUID REFERENCES public.courier_partners(id) ON DELETE SET NULL,
  courier_name TEXT NOT NULL,
  ecommerce_platform TEXT,
  description TEXT NOT NULL,
  weight_kg NUMERIC(6,2) CHECK (weight_kg >= 0),
  storage_location TEXT,
  qr_token TEXT NOT NULL UNIQUE,
  current_status TEXT NOT NULL DEFAULT 'Expected' CHECK (current_status IN (
    'Expected',
    'Received at hub',
    'Scanned',
    'Verified',
    'Stored',
    'Ready for delivery',
    'Delivery scheduled',
    'Out for delivery',
    'Delivered',
    'Delivery attempted',
    'Returned',
    'Cancelled'
  )),
  arrived_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Parcel Events (Immutable Lifecycle Audit Trail)
CREATE TABLE IF NOT EXISTS public.parcel_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT,
  location TEXT,
  notes TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Delivery Slots
CREATE TABLE IF NOT EXISTS public.delivery_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hub_id UUID NOT NULL REFERENCES public.parcel_hubs(id) ON DELETE CASCADE,
  society_id UUID NOT NULL REFERENCES public.societies(id) ON DELETE CASCADE,
  slot_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  max_capacity INTEGER NOT NULL CHECK (max_capacity > 0),
  booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0 AND booked_count <= max_capacity),
  staff_available INTEGER NOT NULL DEFAULT 1 CHECK (staff_available >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_time > start_time),
  UNIQUE (hub_id, society_id, slot_date, start_time, end_time)
);

-- 12. Delivery Bookings
CREATE TABLE IF NOT EXISTS public.delivery_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  slot_id UUID NOT NULL REFERENCES public.delivery_slots(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'rescheduled', 'cancelled', 'completed', 'failed')),
  delivery_instructions TEXT,
  reschedule_count INTEGER NOT NULL DEFAULT 0,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Only one active confirmed booking per parcel at a time
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_booking_per_parcel
  ON public.delivery_bookings(parcel_id)
  WHERE status = 'confirmed';

-- 13. Delivery Assignments
CREATE TABLE IF NOT EXISTS public.delivery_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  booking_id UUID REFERENCES public.delivery_bookings(id) ON DELETE SET NULL,
  personnel_id UUID NOT NULL REFERENCES public.delivery_personnel(id) ON DELETE RESTRICT,
  assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  route_sequence INTEGER NOT NULL DEFAULT 1,
  route_notes TEXT,
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'in_progress', 'completed', 'failed', 'reassigned')),
  failure_reason TEXT,
  completed_at TIMESTAMPTZ,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. OTP Verifications (Hashed OTPs only)
CREATE TABLE IF NOT EXISTS public.otp_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  otp_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  verified_at TIMESTAMPTZ,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_invalidated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. Notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  parcel_id UUID REFERENCES public.parcels(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'parcel_update' CHECK (category IN ('parcel_update', 'slot_reminder', 'otp_alert', 'system', 'support')),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. Return Requests
CREATE TABLE IF NOT EXISTS public.return_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  pickup_slot_date DATE,
  pickup_window TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'pickup_scheduled', 'picked_up', 'returned_to_courier', 'rejected')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. Support Tickets
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  parcel_id UUID REFERENCES public.parcels(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolution_notes TEXT,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. Audit Logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  ip_address TEXT,
  user_agent TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Performance Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role_code);
CREATE INDEX IF NOT EXISTS idx_profiles_society ON public.profiles(society_id);
CREATE INDEX IF NOT EXISTS idx_parcels_customer ON public.parcels(customer_id);
CREATE INDEX IF NOT EXISTS idx_parcels_society ON public.parcels(society_id);
CREATE INDEX IF NOT EXISTS idx_parcels_hub ON public.parcels(hub_id);
CREATE INDEX IF NOT EXISTS idx_parcels_status ON public.parcels(current_status);
CREATE INDEX IF NOT EXISTS idx_parcels_ext_tracking ON public.parcels(external_tracking_id);
CREATE INDEX IF NOT EXISTS idx_parcel_events_parcel ON public.parcel_events(parcel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_delivery_slots_lookup ON public.delivery_slots(society_id, slot_date, is_active);
CREATE INDEX IF NOT EXISTS idx_delivery_bookings_customer ON public.delivery_bookings(customer_id);
CREATE INDEX IF NOT EXISTS idx_delivery_assignments_personnel ON public.delivery_assignments(personnel_id, status);
CREATE INDEX IF NOT EXISTS idx_otp_parcel_active ON public.otp_verifications(parcel_id) WHERE is_invalidated = FALSE AND verified_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications(recipient_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs(entity_type, entity_id, created_at DESC);
-- PARCELBRIDGE: Row Level Security (RLS) Policies (Hardened)
-- Migration: 202611250002_rls_policies.sql
-- Note: Safe for fresh execution after 0001. Uses DROP POLICY IF EXISTS / CREATE OR REPLACE for idempotency.

-- ============================================================================
-- 1. SECURITY DEFINER Helper Functions (Explicit safe search_path, restricted exec)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_profile_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id FROM public.profiles WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_role_code()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT role_code FROM public.profiles WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_society_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT society_id FROM public.profiles WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

-- Only super_admin has platform-wide (cross-society) administrative access
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(public.current_role_code() = 'super_admin', FALSE);
$$;

-- Both society_admin and hub_manager are strictly scoped to their assigned society_id
CREATE OR REPLACE FUNCTION public.is_society_staff_of(target_society_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    public.current_role_code() IN ('society_admin', 'hub_manager')
    AND public.current_society_id() IS NOT NULL
    AND public.current_society_id() = target_society_id,
    FALSE
  );
$$;

-- Breaks RLS recursion between parcels <-> delivery_assignments
CREATE OR REPLACE FUNCTION public.is_driver_assigned_to_parcel(target_parcel_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.delivery_assignments da
    JOIN public.delivery_personnel dp ON dp.id = da.personnel_id
    WHERE da.parcel_id = target_parcel_id
      AND dp.profile_id = public.current_profile_id()
      AND da.status IN ('assigned', 'in_progress', 'completed')
  );
$$;

-- Restrict helper function execution to authenticated & service_role only
REVOKE ALL ON FUNCTION public.current_profile_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_role_code() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_society_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_society_staff_of(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_driver_assigned_to_parcel(UUID) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.current_profile_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_role_code() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_society_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_society_staff_of(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_driver_assigned_to_parcel(UUID) TO authenticated, service_role;

-- ============================================================================
-- 2. Defense-in-Depth Triggers (SECURITY INVOKER, Genuine JSONB Allowlists)
-- ============================================================================

-- 2.1 Profile Complete Allowlist:
-- Ordinary users may ONLY modify: full_name, phone, flat_number, avatar_url, updated_at.
-- Every other column (including any future columns) is rejected via JSONB diff.
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allowed CONSTANT TEXT[] := ARRAY['full_name', 'phone', 'flat_number', 'avatar_url', 'updated_at'];
BEGIN
  IF auth.role() = 'service_role' OR current_user = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF session_user IN ('postgres', 'supabase_admin')
     AND current_user IN ('postgres', 'supabase_admin')
     AND NULLIF(current_setting('request.jwt.claims', TRUE), '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF auth.role() = 'authenticated' AND public.current_role_code() = 'super_admin' THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'FORBIDDEN_PRIVILEGE_ESCALATION: Only allowlisted profile columns (full_name, phone, flat_number, avatar_url) may be updated';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_profile_privilege_escalation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prevent_profile_privilege_escalation() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_prevent_profile_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profile_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

-- 2.2 Delivery Booking Customer Update Guard:
-- Customers may ONLY modify: delivery_instructions, updated_at.
CREATE OR REPLACE FUNCTION public.enforce_booking_customer_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allowed CONSTANT TEXT[] := ARRAY['delivery_instructions', 'updated_at'];
BEGIN
  IF auth.role() = 'service_role' OR current_user = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF session_user IN ('postgres', 'supabase_admin')
     AND current_user IN ('postgres', 'supabase_admin')
     AND NULLIF(current_setting('request.jwt.claims', TRUE), '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF auth.role() = 'authenticated' AND public.current_role_code() IN ('super_admin', 'society_admin', 'hub_manager') THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'FORBIDDEN_BOOKING_TAMPERING: Customers may only update delivery_instructions';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_booking_customer_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enforce_booking_customer_update() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_booking_customer_update ON public.delivery_bookings;
CREATE TRIGGER trg_enforce_booking_customer_update
  BEFORE UPDATE ON public.delivery_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_booking_customer_update();

-- 2.3 Return Request Customer Update Guard:
-- Customers may ONLY modify: reason, pickup_slot_date, pickup_window, updated_at while status = 'requested'.
CREATE OR REPLACE FUNCTION public.enforce_return_request_customer_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allowed CONSTANT TEXT[] := ARRAY['reason', 'pickup_slot_date', 'pickup_window', 'updated_at'];
BEGIN
  IF auth.role() = 'service_role' OR current_user = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF session_user IN ('postgres', 'supabase_admin')
     AND current_user IN ('postgres', 'supabase_admin')
     AND NULLIF(current_setting('request.jwt.claims', TRUE), '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF auth.role() = 'authenticated' AND public.current_role_code() IN ('super_admin', 'society_admin', 'hub_manager') THEN
    RETURN NEW;
  END IF;

  IF OLD.status <> 'requested'
     OR (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'FORBIDDEN_RETURN_TAMPERING: Customers may only update reason, pickup_slot_date, or pickup_window while status is requested';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_return_request_customer_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enforce_return_request_customer_update() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_return_request_customer_update ON public.return_requests;
CREATE TRIGGER trg_enforce_return_request_customer_update
  BEFORE UPDATE ON public.return_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_return_request_customer_update();

-- 2.4 Support Ticket Customer Update Guard:
-- Customers may ONLY modify: subject, description, priority, updated_at.
CREATE OR REPLACE FUNCTION public.enforce_support_ticket_customer_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_allowed CONSTANT TEXT[] := ARRAY['subject', 'description', 'priority', 'updated_at'];
BEGIN
  IF auth.role() = 'service_role' OR current_user = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF session_user IN ('postgres', 'supabase_admin')
     AND current_user IN ('postgres', 'supabase_admin')
     AND NULLIF(current_setting('request.jwt.claims', TRUE), '') IS NULL THEN
    RETURN NEW;
  END IF;

  IF auth.role() = 'authenticated' AND public.current_role_code() IN ('super_admin', 'society_admin', 'hub_manager') THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'FORBIDDEN_TICKET_TAMPERING: Customers may only update subject, description, or priority';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_support_ticket_customer_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enforce_support_ticket_customer_update() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_support_ticket_customer_update ON public.support_tickets;
CREATE TRIGGER trg_enforce_support_ticket_customer_update
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_support_ticket_customer_update();

-- Remove obsolete direct-driver assignment trigger if present from earlier revision
DROP TRIGGER IF EXISTS trg_enforce_driver_assignment_update ON public.delivery_assignments;
DROP FUNCTION IF EXISTS public.enforce_driver_assignment_update();

-- ============================================================================
-- 3. Enable RLS on All 18 Application Tables
-- ============================================================================

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.societies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.residential_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parcel_hubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parcels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parcel_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_personnel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 4. Table Policies & Column-Level Privileges
-- ============================================================================

-- 4.1 Roles: Authenticated read-only; no client writes allowed
DROP POLICY IF EXISTS roles_authenticated_read ON public.roles;
CREATE POLICY roles_authenticated_read ON public.roles
  FOR SELECT TO authenticated
  USING (TRUE);

-- 4.2 Profiles: Revoke broad SELECT from PUBLIC, anon, authenticated so password_hash,
-- auth_user_id, and email are NEVER directly selectable by clients. service_role retains full access.
REVOKE SELECT ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  full_name,
  phone,
  role_code,
  society_id,
  unit_id,
  flat_number,
  avatar_url,
  is_active,
  is_demo,
  created_at,
  updated_at
) ON public.profiles TO authenticated;

DROP POLICY IF EXISTS profiles_self_select ON public.profiles;
CREATE POLICY profiles_self_select ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = public.current_profile_id()
    OR public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
CREATE POLICY profiles_self_update ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = public.current_profile_id())
  WITH CHECK (
    id = public.current_profile_id()
    AND auth_user_id = auth.uid()
    AND role_code = public.current_role_code()
    AND society_id IS NOT DISTINCT FROM public.current_society_id()
    AND is_active = TRUE
  );

DROP POLICY IF EXISTS profiles_super_admin_all ON public.profiles;
CREATE POLICY profiles_super_admin_all ON public.profiles
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4.3 Societies: Authenticated read active; super_admin manages all; society staff updates own society only
DROP POLICY IF EXISTS societies_read ON public.societies;
CREATE POLICY societies_read ON public.societies
  FOR SELECT TO authenticated
  USING (
    is_active = TRUE
    OR public.is_super_admin()
    OR public.is_society_staff_of(id)
  );

DROP POLICY IF EXISTS societies_super_admin_write ON public.societies;
CREATE POLICY societies_super_admin_write ON public.societies
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS societies_society_admin_update ON public.societies;
CREATE POLICY societies_society_admin_update ON public.societies
  FOR UPDATE TO authenticated
  USING (public.is_society_staff_of(id))
  WITH CHECK (public.is_society_staff_of(id));

-- 4.4 Residential Units: Residents/staff read own society; society staff manages own society; super_admin all
DROP POLICY IF EXISTS residential_units_select ON public.residential_units;
CREATE POLICY residential_units_select ON public.residential_units
  FOR SELECT TO authenticated
  USING (
    society_id = public.current_society_id()
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS residential_units_admin_write ON public.residential_units;
CREATE POLICY residential_units_admin_write ON public.residential_units
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  )
  WITH CHECK (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

-- 4.5 Parcel Hubs: Authenticated read active; super_admin & scoped society staff manage
DROP POLICY IF EXISTS hubs_read ON public.parcel_hubs;
CREATE POLICY hubs_read ON public.parcel_hubs
  FOR SELECT TO authenticated
  USING (
    is_active = TRUE
    OR public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

DROP POLICY IF EXISTS hubs_admin_write ON public.parcel_hubs;
CREATE POLICY hubs_admin_write ON public.parcel_hubs
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  )
  WITH CHECK (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

-- 4.6 Parcels: Customer own only; delivery_personnel assigned only; society staff own society; super_admin all
DROP POLICY IF EXISTS parcels_customer_select ON public.parcels;
CREATE POLICY parcels_customer_select ON public.parcels
  FOR SELECT TO authenticated
  USING (
    customer_id = public.current_profile_id()
    OR public.is_super_admin()
    OR public.is_society_staff_of(society_id)
    OR public.is_driver_assigned_to_parcel(id)
  );

DROP POLICY IF EXISTS parcels_admin_write ON public.parcels;
CREATE POLICY parcels_admin_write ON public.parcels
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  )
  WITH CHECK (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

-- 4.7 Parcel Events: Follow parcel visibility
DROP POLICY IF EXISTS parcel_events_select ON public.parcel_events;
CREATE POLICY parcel_events_select ON public.parcel_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = parcel_events.parcel_id
        AND (
          p.customer_id = public.current_profile_id()
          OR public.is_super_admin()
          OR public.is_society_staff_of(p.society_id)
          OR public.is_driver_assigned_to_parcel(p.id)
        )
    )
  );

DROP POLICY IF EXISTS parcel_events_admin_insert ON public.parcel_events;
CREATE POLICY parcel_events_admin_insert ON public.parcel_events
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = parcel_events.parcel_id
        AND (public.is_super_admin() OR public.is_society_staff_of(p.society_id))
    )
  );

-- 4.8 Delivery Slots: Authenticated read active; super_admin & scoped society staff write
DROP POLICY IF EXISTS delivery_slots_select ON public.delivery_slots;
CREATE POLICY delivery_slots_select ON public.delivery_slots
  FOR SELECT TO authenticated
  USING (
    is_active = TRUE
    OR public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

DROP POLICY IF EXISTS delivery_slots_admin_write ON public.delivery_slots;
CREATE POLICY delivery_slots_admin_write ON public.delivery_slots
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  )
  WITH CHECK (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
  );

-- 4.9 Delivery Bookings:
-- Customers read own bookings and may only update delivery_instructions (protected by trigger).
-- Booking creation/rescheduling/cancellation must go through atomic RPCs (service_role) or scoped admin.
DROP POLICY IF EXISTS delivery_bookings_select ON public.delivery_bookings;
CREATE POLICY delivery_bookings_select ON public.delivery_bookings
  FOR SELECT TO authenticated
  USING (
    customer_id = public.current_profile_id()
    OR public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

DROP POLICY IF EXISTS delivery_bookings_insert ON public.delivery_bookings;
DROP POLICY IF EXISTS delivery_bookings_admin_insert ON public.delivery_bookings;
CREATE POLICY delivery_bookings_admin_insert ON public.delivery_bookings
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

DROP POLICY IF EXISTS delivery_bookings_update ON public.delivery_bookings;
DROP POLICY IF EXISTS delivery_bookings_customer_update ON public.delivery_bookings;
CREATE POLICY delivery_bookings_customer_update ON public.delivery_bookings
  FOR UPDATE TO authenticated
  USING (
    customer_id = public.current_profile_id()
    AND EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  )
  WITH CHECK (
    customer_id = public.current_profile_id()
    AND EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  );

DROP POLICY IF EXISTS delivery_bookings_admin_update ON public.delivery_bookings;
CREATE POLICY delivery_bookings_admin_update ON public.delivery_bookings
  FOR UPDATE TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_bookings.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

-- 4.10 Delivery Personnel: Self read; super_admin all; society staff scoped by hub society
DROP POLICY IF EXISTS delivery_personnel_select ON public.delivery_personnel;
CREATE POLICY delivery_personnel_select ON public.delivery_personnel
  FOR SELECT TO authenticated
  USING (
    profile_id = public.current_profile_id()
    OR public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcel_hubs ph
      WHERE ph.id = delivery_personnel.hub_id
        AND public.is_society_staff_of(ph.society_id)
    )
  );

DROP POLICY IF EXISTS delivery_personnel_admin_write ON public.delivery_personnel;
CREATE POLICY delivery_personnel_admin_write ON public.delivery_personnel
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcel_hubs ph
      WHERE ph.id = delivery_personnel.hub_id
        AND public.is_society_staff_of(ph.society_id)
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcel_hubs ph
      WHERE ph.id = delivery_personnel.hub_id
        AND public.is_society_staff_of(ph.society_id)
    )
  );

-- 4.11 Delivery Assignments:
-- Assigned drivers have READ-ONLY access. All assignment updates (including completion) must go
-- through the Express backend (service_role) after OTP verification, or scoped admin/super_admin.
DROP POLICY IF EXISTS delivery_assignments_select ON public.delivery_assignments;
CREATE POLICY delivery_assignments_select ON public.delivery_assignments
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.delivery_personnel dp
      WHERE dp.id = delivery_assignments.personnel_id
        AND dp.profile_id = public.current_profile_id()
    )
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_assignments.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

DROP POLICY IF EXISTS delivery_assignments_driver_update ON public.delivery_assignments;

DROP POLICY IF EXISTS delivery_assignments_admin_write ON public.delivery_assignments;
CREATE POLICY delivery_assignments_admin_write ON public.delivery_assignments
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_assignments.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = delivery_assignments.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

-- 4.12 OTP Verifications: NEVER accessible to ordinary clients via PostgREST (server service_role only)
DROP POLICY IF EXISTS otp_no_client_access ON public.otp_verifications;
CREATE POLICY otp_no_client_access ON public.otp_verifications
  FOR ALL TO authenticated, anon
  USING (FALSE)
  WITH CHECK (FALSE);

-- 4.13 Notifications: Column-level grant restricts authenticated users to updating ONLY is_read
REVOKE UPDATE ON public.notifications FROM authenticated;
GRANT UPDATE (is_read) ON public.notifications TO authenticated;

DROP POLICY IF EXISTS notifications_recipient_select ON public.notifications;
CREATE POLICY notifications_recipient_select ON public.notifications
  FOR SELECT TO authenticated
  USING (
    recipient_id = public.current_profile_id()
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS notifications_recipient_update ON public.notifications;
CREATE POLICY notifications_recipient_update ON public.notifications
  FOR UPDATE TO authenticated
  USING (recipient_id = public.current_profile_id())
  WITH CHECK (recipient_id = public.current_profile_id());

DROP POLICY IF EXISTS notifications_super_admin_all ON public.notifications;
CREATE POLICY notifications_super_admin_all ON public.notifications
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4.14 Courier Partners: Contains webhook_secret_hash & api_key_prefix -> super_admin only
DROP POLICY IF EXISTS courier_partners_admin_only ON public.courier_partners;
CREATE POLICY courier_partners_admin_only ON public.courier_partners
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4.15 Business Partners: Owner reads/submits own enquiry; super_admin manages all
DROP POLICY IF EXISTS business_partners_select ON public.business_partners;
CREATE POLICY business_partners_select ON public.business_partners
  FOR SELECT TO authenticated
  USING (
    profile_id = public.current_profile_id()
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS business_partners_insert ON public.business_partners;
CREATE POLICY business_partners_insert ON public.business_partners
  FOR INSERT TO authenticated
  WITH CHECK (
    (profile_id = public.current_profile_id() AND status = 'pending')
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS business_partners_super_admin_update ON public.business_partners;
CREATE POLICY business_partners_super_admin_update ON public.business_partners
  FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4.16 Return Requests: Split SELECT, INSERT, UPDATE (customers cannot approve or alter status/ownership)
DROP POLICY IF EXISTS return_requests_owner ON public.return_requests;
DROP POLICY IF EXISTS return_requests_select ON public.return_requests;
CREATE POLICY return_requests_select ON public.return_requests
  FOR SELECT TO authenticated
  USING (
    customer_id = public.current_profile_id()
    OR public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

DROP POLICY IF EXISTS return_requests_customer_insert ON public.return_requests;
CREATE POLICY return_requests_customer_insert ON public.return_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    customer_id = public.current_profile_id()
    AND status = 'requested'
    AND is_demo = FALSE
    AND EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  );

DROP POLICY IF EXISTS return_requests_customer_update ON public.return_requests;
CREATE POLICY return_requests_customer_update ON public.return_requests
  FOR UPDATE TO authenticated
  USING (
    customer_id = public.current_profile_id()
    AND EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  )
  WITH CHECK (
    customer_id = public.current_profile_id()
    AND status = 'requested'
    AND EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  );

DROP POLICY IF EXISTS return_requests_admin_write ON public.return_requests;
CREATE POLICY return_requests_admin_write ON public.return_requests
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = return_requests.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

-- 4.17 Support Tickets: Split SELECT, INSERT, UPDATE (customers cannot alter status, assigned_to, resolution_notes)
DROP POLICY IF EXISTS support_tickets_owner ON public.support_tickets;
DROP POLICY IF EXISTS support_tickets_select ON public.support_tickets;
CREATE POLICY support_tickets_select ON public.support_tickets
  FOR SELECT TO authenticated
  USING (
    customer_id = public.current_profile_id()
    OR public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.profiles pr
      WHERE pr.id = support_tickets.customer_id
        AND public.is_society_staff_of(pr.society_id)
    )
  );

DROP POLICY IF EXISTS support_tickets_customer_insert ON public.support_tickets;
CREATE POLICY support_tickets_customer_insert ON public.support_tickets
  FOR INSERT TO authenticated
  WITH CHECK (
    customer_id = public.current_profile_id()
    AND status = 'open'
    AND assigned_to IS NULL
    AND resolution_notes IS NULL
    AND is_demo = FALSE
    AND (
      parcel_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.parcels p
        WHERE p.id = support_tickets.parcel_id
          AND p.customer_id = public.current_profile_id()
      )
    )
  );

DROP POLICY IF EXISTS support_tickets_customer_update ON public.support_tickets;
CREATE POLICY support_tickets_customer_update ON public.support_tickets
  FOR UPDATE TO authenticated
  USING (customer_id = public.current_profile_id())
  WITH CHECK (
    customer_id = public.current_profile_id()
    AND assigned_to IS NULL
    AND resolution_notes IS NULL
  );

DROP POLICY IF EXISTS support_tickets_admin_write ON public.support_tickets;
CREATE POLICY support_tickets_admin_write ON public.support_tickets
  FOR ALL TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.profiles pr
      WHERE pr.id = support_tickets.customer_id
        AND public.is_society_staff_of(pr.society_id)
    )
  )
  WITH CHECK (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.profiles pr
      WHERE pr.id = support_tickets.customer_id
        AND public.is_society_staff_of(pr.society_id)
    )
  );

-- 4.18 Audit Logs: super_admin read only; no client insert/update/delete
DROP POLICY IF EXISTS audit_logs_super_admin ON public.audit_logs;
CREATE POLICY audit_logs_super_admin ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- ============================================================================
-- 5. Post-Migration Privilege Verification
-- ============================================================================
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.profiles', 'SELECT')
     OR has_table_privilege('authenticated', 'public.profiles', 'SELECT') THEN
    RAISE EXCEPTION 'PRIVILEGE_CHECK_FAILED: Table-level SELECT on public.profiles must be revoked from anon and authenticated';
  END IF;

  IF has_column_privilege('authenticated', 'public.profiles', 'password_hash', 'SELECT')
     OR has_column_privilege('authenticated', 'public.profiles', 'auth_user_id', 'SELECT')
     OR has_column_privilege('authenticated', 'public.profiles', 'email', 'SELECT') THEN
    RAISE EXCEPTION 'PRIVILEGE_CHECK_FAILED: Sensitive columns (password_hash, auth_user_id, email) must not be selectable by authenticated';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.profiles', 'full_name', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.profiles', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.profiles', 'password_hash', 'SELECT') THEN
    RAISE EXCEPTION 'PRIVILEGE_CHECK_FAILED: Expected safe authenticated column SELECT and full service_role SELECT missing';
  END IF;
END;
$$;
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

-- PARCELBRIDGE: Universal E-Commerce Integration Engine & Idempotency
-- Migration: 202611250005_integrations_and_idempotency.sql
-- Prerequisites: 202611250001..0004
-- Safe to re-run idempotently.

-- 1. Extend courier_partners with per-partner credentials, permissions & rotation metadata
ALTER TABLE public.courier_partners
  ADD COLUMN IF NOT EXISTS owner_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS api_key_hash TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_ciphertext TEXT,
  ADD COLUMN IF NOT EXISTS allowed_platforms TEXT[] NOT NULL DEFAULT ARRAY['generic']::TEXT[],
  ADD COLUMN IF NOT EXISTS allowed_events TEXT[] NOT NULL DEFAULT ARRAY['parcel.intake', 'parcel.dispatched', 'parcel.arrived_at_gate', 'parcel.cancelled']::TEXT[],
  ADD COLUMN IF NOT EXISTS allowed_society_ids UUID[],
  ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_courier_partners_owner ON public.courier_partners(owner_profile_id);
CREATE INDEX IF NOT EXISTS idx_parcels_courier_partner ON public.parcels(courier_partner_id);

-- 2. Durable Integration & Webhook Event Log with Idempotency
CREATE TABLE IF NOT EXISTS public.integration_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL REFERENCES public.courier_partners(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('intake', 'webhook')),
  platform TEXT NOT NULL,
  event_type TEXT NOT NULL,
  external_tracking_id TEXT NOT NULL,
  parcel_id UUID REFERENCES public.parcels(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'processed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_payload JSONB,
  error_message TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (partner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_integration_events_partner_status
  ON public.integration_events(partner_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_integration_events_updated_at ON public.integration_events;
CREATE TRIGGER trg_integration_events_updated_at
  BEFORE UPDATE ON public.integration_events
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.integration_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_events_select ON public.integration_events;
CREATE POLICY integration_events_select ON public.integration_events
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.courier_partners cp
      WHERE cp.id = integration_events.partner_id
        AND cp.owner_profile_id = public.current_profile_id()
    )
  );

-- PARCELBRIDGE: Modular Notification Delivery Tracking & Proof of Delivery Metadata
-- Migration: 202611250006_notifications_and_pod.sql
-- Prerequisites: 202611250001..0005
-- Safe to re-run idempotently.

-- 1. Notification Delivery Log (tracks in_app, email, sms, whatsapp, push without storing plaintext OTPs)
CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID REFERENCES public.notifications(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  parcel_id UUID REFERENCES public.parcels(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'parcel.registered',
    'parcel.arrived_at_hub',
    'parcel.ready',
    'slot.booked',
    'slot.rescheduled',
    'parcel.out_for_delivery',
    'parcel.delivered',
    'parcel.cancelled_or_failed'
  )),
  dedupe_key TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email', 'sms', 'whatsapp', 'push')),
  status TEXT NOT NULL CHECK (status IN ('SENT', 'FAILED', 'PENDING', 'NOT_CONFIGURED')),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  provider_name TEXT,
  provider_message_id TEXT,
  error_message TEXT,
  last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_id, channel, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_recipient
  ON public.notification_deliveries(recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_status
  ON public.notification_deliveries(status, created_at DESC);

DROP TRIGGER IF EXISTS trg_notification_deliveries_updated_at ON public.notification_deliveries;
CREATE TRIGGER trg_notification_deliveries_updated_at
  BEFORE UPDATE ON public.notification_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_deliveries_select ON public.notification_deliveries;
CREATE POLICY notification_deliveries_select ON public.notification_deliveries
  FOR SELECT TO authenticated
  USING (
    recipient_id = public.current_profile_id()
    OR public.is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = notification_deliveries.parcel_id
        AND public.is_society_staff_of(p.society_id)
    )
  );

-- 2. Proof of Delivery (POD) Metadata (files stored in private parcel-proofs bucket)
CREATE TABLE IF NOT EXISTS public.parcel_proofs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_id UUID NOT NULL REFERENCES public.parcels(id) ON DELETE CASCADE,
  society_id UUID NOT NULL REFERENCES public.societies(id) ON DELETE RESTRICT,
  uploaded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  storage_bucket TEXT NOT NULL DEFAULT 'parcel-proofs',
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 5242880),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_parcel_proofs_parcel ON public.parcel_proofs(parcel_id, created_at DESC);

ALTER TABLE public.parcel_proofs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS parcel_proofs_metadata_select ON public.parcel_proofs;
CREATE POLICY parcel_proofs_metadata_select ON public.parcel_proofs
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR public.is_society_staff_of(society_id)
    OR (public.current_role_code() = 'delivery_personnel' AND public.is_driver_assigned_to_parcel(parcel_id))
    OR EXISTS (
      SELECT 1 FROM public.parcels p
      WHERE p.id = parcel_proofs.parcel_id
        AND p.customer_id = public.current_profile_id()
    )
  );


-- PARCELBRIDGE: Enforce Uppercase Society Codes
-- Migration: 202611250007_society_code_uppercase.sql
-- Prerequisites: 202611250001..0006
-- Safe to re-run idempotently.

UPDATE public.societies
SET code = upper(trim(code))
WHERE code IS DISTINCT FROM upper(trim(code));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_societies_code_uppercase'
      AND conrelid = 'public.societies'::regclass
  ) THEN
    ALTER TABLE public.societies
      ADD CONSTRAINT chk_societies_code_uppercase
      CHECK (code = upper(code));
  END IF;
END $$;
