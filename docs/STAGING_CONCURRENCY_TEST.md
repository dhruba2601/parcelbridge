# Staging Concurrency Verification (`verifyConcurrency.ts`)

Use [verifyConcurrency.ts](../backend/src/scripts/verifyConcurrency.ts) **only against a staging Supabase project** after applying migrations `0001`–`0006`.

## Prerequisites
1. Create or identify a staging delivery slot with `max_capacity - booked_count = 1`.
2. Create two eligible test parcels (`Stored`, `Ready for delivery`, or `Delivery attempted`) belonging to two different test customers in that slot's society and hub.

## Running
Set the following environment variables in a staging shell (never commit them):
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `CONCURRENCY_TEST_SLOT_ID`
- `CONCURRENCY_TEST_PARCEL_A_ID`
- `CONCURRENCY_TEST_CUSTOMER_A_ID`
- `CONCURRENCY_TEST_PARCEL_B_ID`
- `CONCURRENCY_TEST_CUSTOMER_B_ID`

Then run from `backend/`:
```bash
npx tsx src/scripts/verifyConcurrency.ts
```

Expected output: `PASS: Exactly one concurrent booking succeeded and the second was rejected atomically.`
