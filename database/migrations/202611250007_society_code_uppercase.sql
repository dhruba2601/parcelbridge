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
