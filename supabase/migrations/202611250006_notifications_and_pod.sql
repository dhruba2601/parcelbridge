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
