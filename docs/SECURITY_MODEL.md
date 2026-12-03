# PARCELBRIDGE Security Model

## 1. How the Backend Connects to Supabase
The Express backend (`backend/src/config/supabase.ts`) connects to Supabase using `SUPABASE_SERVICE_ROLE_KEY` (`service_role`).

**Critical architectural fact:** In PostgreSQL / Supabase, the `service_role` key **bypasses Row Level Security (RLS)** on all tables and storage buckets.

## 2. How Users Authenticate
- Users register and log in through Express (`POST /api/v1/auth/register`, `POST /api/v1/auth/login`), which issues a **custom HS256 JWT** signed with `JWT_SECRET` where `sub` equals `public.profiles.id`.
- Express verifies this custom JWT in `backend/src/middleware/auth.ts` (`authenticate`, `requireRoles`).
- Users do **not** send Supabase Auth JWTs to the Express API.

## 3. Where Real Access Control Lives
Because the Express backend uses `service_role` and custom JWTs:
- **Express application code is the primary enforcement boundary** for authentication, role checks (`requireRoles`), society/tenant isolation, customer parcel ownership, driver assignment ownership, and Proof-of-Delivery authorization.
- Every backend route, controller, service, and `service_role` RPC (`reserve_delivery_slot`, `cancel_delivery_booking`) must explicitly validate `req.user` (`sub`, `role`, `societyId`) against database records.

## 4. Role of Row Level Security (RLS) Policies
- The RLS policies, column-level `GRANT`/`REVOKE` rules, and `SECURITY INVOKER` triggers in `database/migrations/202611250002_rls_policies.sql` through `0006` are a **defense-in-depth backup layer**, not the main runtime protection for Express API traffic.
- They protect the database if a client ever attempts direct PostgREST or Supabase Storage access using the public `anon` key or a Supabase Auth `authenticated` JWT (mapped via `public.profiles.auth_user_id = auth.uid()`).
- Without a linked `auth_user_id`, direct Supabase client queries fail closed.
