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
