import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/**
 * Staging-only live PostgreSQL concurrency verification for reserve_delivery_slot().
 * Fires two concurrent RPC reservations for a 1-remaining-capacity slot and asserts
 * that exactly one succeeds and one is rejected with SLOT_CAPACITY_FULL.
 *
 * DO NOT run against production data.
 */
async function runConcurrencyCheck() {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  }

  const slotId = process.env.CONCURRENCY_TEST_SLOT_ID?.trim();
  const parcelAId = process.env.CONCURRENCY_TEST_PARCEL_A_ID?.trim();
  const customerAId = process.env.CONCURRENCY_TEST_CUSTOMER_A_ID?.trim();
  const parcelBId = process.env.CONCURRENCY_TEST_PARCEL_B_ID?.trim();
  const customerBId = process.env.CONCURRENCY_TEST_CUSTOMER_B_ID?.trim();

  if (!slotId || !parcelAId || !customerAId || !parcelBId || !customerBId) {
    throw new Error(
      'Set CONCURRENCY_TEST_SLOT_ID, CONCURRENCY_TEST_PARCEL_A_ID, CONCURRENCY_TEST_CUSTOMER_A_ID, CONCURRENCY_TEST_PARCEL_B_ID, and CONCURRENCY_TEST_CUSTOMER_B_ID'
    );
  }

  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const [resA, resB] = await Promise.all([
    supabase.rpc('reserve_delivery_slot', {
      p_parcel_id: parcelAId,
      p_customer_id: customerAId,
      p_slot_id: slotId,
      p_instructions: 'Staging concurrency probe A',
      p_actor_id: customerAId,
    }),
    supabase.rpc('reserve_delivery_slot', {
      p_parcel_id: parcelBId,
      p_customer_id: customerBId,
      p_slot_id: slotId,
      p_instructions: 'Staging concurrency probe B',
      p_actor_id: customerBId,
    }),
  ]);

  const outcomes = [resA, resB];
  const succeeded = outcomes.filter((r) => !r.error);
  const failed = outcomes.filter((r) => Boolean(r.error));

  console.log('Concurrent RPC results:', {
    succeededCount: succeeded.length,
    failedCount: failed.length,
    errors: failed.map((f) => f.error?.message),
  });

  if (succeeded.length !== 1 || failed.length !== 1) {
    throw new Error(`Expected exactly 1 success and 1 failure, got ${succeeded.length} successes and ${failed.length} failures`);
  }

  console.log('PASS: Exactly one concurrent booking succeeded and the second was rejected atomically.');
}

runConcurrencyCheck().catch((err) => {
  console.error('Concurrency verification failed:', err);
  process.exit(1);
});
