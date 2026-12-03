import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { createApp } from '../app';
import { env } from '../config/env';
import * as supabaseConfig from '../config/supabase';
import { repo } from '../db/repository';
import { signAuthToken } from '../services/authService';

const app = createApp();

describe('Migration 0003 & Scheduling Remediation (Memory-Driver API + Static SQL)', () => {
  let customerToken = '';
  let customerId = '';
  let customer2Token = '';
  let superAdminToken = '';
  let society1AdminToken = '';
  let hub1ManagerToken = '';
  let driverToken = '';

  const society1Id = repo.memory.societies[0].id;
  const society2Id = repo.memory.societies[1].id;
  const hub1Id = repo.memory.hubs[0].id;
  const hub2Id = repo.memory.hubs[1].id;

  beforeEach(() => {
    repo.resetMemoryStore();

    const cust = repo.memory.profiles.find((p) => p.role_code === 'customer')!;
    customerId = cust.id;
    customerToken = signAuthToken({ sub: cust.id, email: cust.email, role: cust.role_code, societyId: cust.society_id });

    const cust2Id = uuidv4();
    repo.memory.profiles.push({
      id: cust2Id,
      email: 'cust2.sched@example.com',
      password_hash: 'x',
      full_name: 'Customer Two',
      phone: null,
      role_code: 'customer',
      society_id: society1Id,
      unit_id: null,
      flat_number: 'B-202',
      is_active: true,
      is_demo: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    customer2Token = signAuthToken({ sub: cust2Id, email: 'cust2.sched@example.com', role: 'customer', societyId: society1Id });

    const sa = repo.memory.profiles.find((p) => p.role_code === 'super_admin')!;
    superAdminToken = signAuthToken({ sub: sa.id, email: sa.email, role: sa.role_code, societyId: sa.society_id });

    const soc = repo.memory.profiles.find((p) => p.role_code === 'society_admin')!;
    society1AdminToken = signAuthToken({ sub: soc.id, email: soc.email, role: soc.role_code, societyId: soc.society_id });

    const hub = repo.memory.profiles.find((p) => p.role_code === 'hub_manager')!;
    hub1ManagerToken = signAuthToken({ sub: hub.id, email: hub.email, role: hub.role_code, societyId: hub.society_id });

    const del = repo.memory.profiles.find((p) => p.role_code === 'delivery_personnel')!;
    driverToken = signAuthToken({ sub: del.id, email: del.email, role: del.role_code, societyId: del.society_id });
  });

  it('1 & 2. Successful customer booking and denial when booking another customer parcel', async () => {
    const parcelId = repo.memory.parcels[0].id;
    const slotId = repo.memory.slots[1].id;

    // Customer 2 cannot book Customer 1 parcel
    const denied = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customer2Token}`)
      .send({ parcelId, slotId });
    expect(denied.status).toBe(403);

    // Customer 1 books own parcel
    const ok = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId, slotId, deliveryInstructions: 'Leave with security' });
    expect(ok.status).toBe(201);
    expect(ok.body.booking.slot_id).toBe(slotId);
  });

  it('3, 4, 5, 6, 7 & 8. Enforces society, hub, driver, and super_admin scheduling authorization', async () => {
    const slotSoc2 = await repo.createSlot({
      hub_id: hub2Id,
      society_id: society2Id,
      slot_date: '2026-12-10',
      start_time: '10:00:00',
      end_time: '12:00:00',
      timezone: 'Asia/Kolkata',
      max_capacity: 5,
      staff_available: 1,
      is_active: true,
      is_demo: true,
    });

    const parcelSoc1 = repo.memory.parcels[0].id;

    // 3. Cross-society slot mismatch denied
    const crossSoc = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId: parcelSoc1, slotId: slotSoc2.id });
    expect(crossSoc.status).toBe(400);

    // 4. Unauthorized driver booking denied
    const driverBook = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ parcelId: parcelSoc1, slotId: repo.memory.slots[1].id });
    expect(driverBook.status).toBe(403);

    // 5. Society 1 admin cannot create slot in Society 2
    const socAdminCross = await request(app)
      .post('/api/v1/delivery-slots')
      .set('Authorization', `Bearer ${society1AdminToken}`)
      .send({
        hubId: hub2Id,
        societyId: society2Id,
        slotDate: '2026-12-11',
        startTime: '10:00:00',
        endTime: '12:00:00',
        maxCapacity: 5,
      });
    expect(socAdminCross.status).toBe(403);

    // 6. Hub 1 manager cannot schedule parcel in Society 2
    const parcelSoc2 = await repo.createParcel({
      internal_parcel_code: 'PB-S2-100',
      external_tracking_id: 'TRK-S2-100',
      customer_id: customerId,
      society_id: society2Id,
      unit_id: null,
      hub_id: hub2Id,
      courier_name: 'DemoCourier',
      ecommerce_platform: null,
      description: 'Soc 2 Parcel',
      weight_kg: 1,
      storage_location: 'R1',
      current_status: 'Stored',
      arrived_at: new Date().toISOString(),
      delivered_at: null,
      is_demo: true,
    });
    const hubCross = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId: parcelSoc2.id, slotId: slotSoc2.id });
    expect(hubCross.status).toBe(403);

    // 7 & 8. Super admin / backend service-role authorized operation succeeds
    const superRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ parcelId: parcelSoc2.id, slotId: slotSoc2.id });
    expect(superRes.status).toBe(201);
  });

  it('9, 10, 11, 12, 13, 14 & 15. Handles full slots, concurrency, same-slot rescheduling, and counter integrity', async () => {
    const tightSlot = await repo.createSlot({
      hub_id: hub1Id,
      society_id: society1Id,
      slot_date: '2026-12-12',
      start_time: '16:00:00',
      end_time: '18:00:00',
      timezone: 'Asia/Kolkata',
      max_capacity: 1,
      staff_available: 1,
      is_active: true,
      is_demo: true,
    });

    const otherSlot = await repo.createSlot({
      hub_id: hub1Id,
      society_id: society1Id,
      slot_date: '2026-12-13',
      start_time: '16:00:00',
      end_time: '18:00:00',
      timezone: 'Asia/Kolkata',
      max_capacity: 2,
      staff_available: 1,
      is_active: true,
      is_demo: true,
    });

    const p1 = repo.memory.parcels[0].id;
    const cust2Id = repo.memory.profiles.find((p) => p.email === 'cust2.sched@example.com')!.id;
    const p2 = (
      await repo.createParcel({
        internal_parcel_code: 'PB-CONC-2',
        external_tracking_id: 'TRK-CONC-2',
        customer_id: cust2Id,
        society_id: society1Id,
        unit_id: null,
        hub_id: hub1Id,
        courier_name: 'DemoCourier',
        ecommerce_platform: null,
        description: 'Concurrent Parcel 2',
        weight_kg: 1,
        storage_location: 'R2',
        current_status: 'Stored',
        arrived_at: new Date().toISOString(),
        delivered_at: null,
        is_demo: true,
      })
    ).id;

    // 10. Two simultaneous requests for final slot -> 1 succeeds, 1 gets 409
    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/delivery-bookings').set('Authorization', `Bearer ${customerToken}`).send({ parcelId: p1, slotId: tightSlot.id }),
      request(app).post('/api/v1/delivery-bookings').set('Authorization', `Bearer ${customer2Token}`).send({ parcelId: p2, slotId: tightSlot.id }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);

    const winnerToken = r1.status === 201 ? customerToken : customer2Token;
    const winnerBookingId = r1.status === 201 ? r1.body.booking.booking_id : r2.body.booking.booking_id;
    const loserToken = r1.status === 201 ? customer2Token : customerToken;
    const loserParcelId = r1.status === 201 ? p2 : p1;

    // 9. Full slot rejection
    const fullReject = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${loserToken}`)
      .send({ parcelId: loserParcelId, slotId: tightSlot.id });
    expect(fullReject.status).toBe(409);

    // 11. Same-slot rescheduling on full slot succeeds & preserves booked_count = 1
    const sameResched = await request(app)
      .patch(`/api/v1/delivery-bookings/${winnerBookingId}`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ slotId: tightSlot.id, deliveryInstructions: 'Updated note' });
    expect(sameResched.status).toBe(200);
    expect(sameResched.body.booking.reschedule_count).toBe(1);
    expect(sameResched.body.booking.remaining_capacity).toBe(0);
    expect(tightSlot.booked_count).toBe(1);

    // 12. Rescheduling to another available slot decrements old slot & increments new slot
    const moveResched = await request(app)
      .patch(`/api/v1/delivery-bookings/${sameResched.body.booking.booking_id}`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ slotId: otherSlot.id });
    expect(moveResched.status).toBe(200);
    expect(moveResched.body.booking.reschedule_count).toBe(2);
    expect(tightSlot.booked_count).toBe(0);
    expect(otherSlot.booked_count).toBe(1);

    // 13 & 18. Loser books tightSlot (now capacity 1), then winner tries to reschedule back to full tightSlot -> fails & preserves winner's booking in otherSlot
    await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${loserToken}`)
      .send({ parcelId: loserParcelId, slotId: tightSlot.id });

    const failMove = await request(app)
      .patch(`/api/v1/delivery-bookings/${moveResched.body.booking.booking_id}`)
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ slotId: tightSlot.id });
    expect(failMove.status).toBe(409);
    expect(otherSlot.booked_count).toBe(1);
    expect(tightSlot.booked_count).toBe(1);

    // 15. Only one active confirmed booking per parcel
    const activeConfirmed = repo.memory.bookings.filter((b) => b.parcel_id === (r1.status === 201 ? p1 : p2) && b.status === 'confirmed');
    expect(activeConfirmed).toHaveLength(1);
  });

  it('16, 17, 19, 20 & 21. Rejects expired slots, invalid timezones, double cancellation, and unverified OTP completion', async () => {
    // 16. Expired slot rejection
    const expiredSlot = await repo.createSlot({
      hub_id: hub1Id,
      society_id: society1Id,
      slot_date: '2020-01-01',
      start_time: '09:00:00',
      end_time: '11:00:00',
      timezone: 'Asia/Kolkata',
      max_capacity: 5,
      staff_available: 1,
      is_active: true,
      is_demo: true,
    });
    const expRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId: repo.memory.parcels[0].id, slotId: expiredSlot.id });
    expect(expRes.status).toBe(400);

    // 17. Invalid timezone rejection
    const badTzRes = await request(app)
      .post('/api/v1/delivery-slots')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        hubId: hub1Id,
        societyId: society1Id,
        slotDate: '2026-12-15',
        startTime: '09:00:00',
        endTime: '11:00:00',
        timezone: 'Mars/Olympus_Mons',
        maxCapacity: 5,
      });
    expect(badTzRes.status).toBe(400);

    // 19 & 21. Cancellation decrements once, reverts parcel status to Stored, and rejects second cancel
    const bookingId = repo.memory.bookings[0].id;
    const slotId = repo.memory.bookings[0].slot_id;
    const slotBefore = repo.memory.slots.find((s) => s.id === slotId)!.booked_count;

    const c1 = await request(app)
      .delete(`/api/v1/delivery-bookings/${bookingId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(c1.status).toBe(200);
    expect(repo.memory.slots.find((s) => s.id === slotId)!.booked_count).toBe(slotBefore - 1);
    expect(repo.memory.parcels.find((p) => p.id === repo.memory.bookings[0].parcel_id)!.current_status).toBe('Stored');

    const c2 = await request(app)
      .delete(`/api/v1/delivery-bookings/${bookingId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(c2.status).toBe(400);

    // 20. Driver cannot mark delivery completed without valid OTP
    const badOtp = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ parcelId: repo.memory.parcels[1].id, otp: '000000' });
    expect(badOtp.status).toBe(400);
  });

  it('Static SQL Audit: verifies 0003 & 0004 lock order, actor attribution, unique index, and RPC grants', () => {
    const sql0003 = fs.readFileSync(
      path.resolve(__dirname, '../../../database/migrations/202611250003_atomic_scheduling_and_triggers.sql'),
      'utf8'
    );
    const sql0004 = fs.readFileSync(
      path.resolve(__dirname, '../../../database/migrations/202611250004_cancel_booking_and_storage.sql'),
      'utf8'
    );

    // 0003 checks
    expect(sql0003).toContain('SET search_path = pg_catalog, public, pg_temp');
    expect(sql0003).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_active_booking_per_parcel');
    expect(sql0003).toContain('REVOKE ALL ON FUNCTION public.reserve_delivery_slot(UUID, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;');
    expect(sql0003).toContain('GRANT EXECUTE ON FUNCTION public.reserve_delivery_slot(UUID, UUID, UUID, TEXT, UUID) TO service_role;');
    expect(sql0003).toContain('pg_catalog.pg_timezone_names');
    expect(sql0003).toContain('v_slot_start_utc <= pg_catalog.now()');
    expect(sql0003).toContain('SLOT_EXPIRED');
    expect(sql0003).toContain('SLOT_COUNTER_UNDERFLOW');
    expect(sql0003).not.toContain('GREATEST(0');
    expect(sql0003).toContain('v_actor.id');
    expect(sql0003).toContain('v_actor.role_code');

    // Canonical lock order in 0003: parcels -> delivery_bookings -> delivery_slots
    const p3 = sql0003.indexOf('FROM public.parcels\n  WHERE id = p_parcel_id\n  FOR UPDATE');
    const b3 = sql0003.indexOf('FROM public.delivery_bookings\n  WHERE parcel_id = p_parcel_id');
    const s3 = sql0003.indexOf('FROM public.delivery_slots\n      WHERE id IN');
    expect(p3).toBeGreaterThan(-1);
    expect(b3).toBeGreaterThan(p3);
    expect(s3).toBeGreaterThan(b3);

    // 0004 checks: no GREATEST(0, ...), strict service_role 2-arg grant, prior-status restoration, canonical lock order
    expect(sql0004).toContain('SET search_path = pg_catalog, public, pg_temp');
    expect(sql0004).not.toContain('GREATEST(0');
    expect(sql0004).toContain('SLOT_COUNTER_UNDERFLOW');
    expect(sql0004).toContain('DROP FUNCTION IF EXISTS public.cancel_delivery_booking(UUID, UUID, BOOLEAN);');
    expect(sql0004).toContain('REVOKE ALL ON FUNCTION public.cancel_delivery_booking(UUID, UUID) FROM PUBLIC, anon, authenticated;');
    expect(sql0004).toContain('GRANT EXECUTE ON FUNCTION public.cancel_delivery_booking(UUID, UUID) TO service_role;');
    expect(sql0004).toContain("AND pe.previous_status IN ('Stored', 'Ready for delivery', 'Delivery attempted')");
    expect(sql0004).toContain('PARCEL_NOT_CANCELLABLE');
    expect(sql0004).toContain('CREATE OR REPLACE FUNCTION public.can_access_parcel_proof(object_name TEXT)');
    expect(sql0004).toContain('public.is_society_staff_of(v_parcel.society_id)');
    expect(sql0004).toContain('public.is_driver_assigned_to_parcel(v_parcel.id)');

    const p4 = sql0004.indexOf('FROM public.parcels\n  WHERE id = v_parcel_id\n  FOR UPDATE');
    const b4 = sql0004.indexOf('FROM public.delivery_bookings\n  WHERE id = p_booking_id\n  FOR UPDATE');
    const s4 = sql0004.indexOf('FROM public.delivery_slots\n  WHERE id = v_booking.slot_id\n  FOR UPDATE');
    expect(p4).toBeGreaterThan(-1);
    expect(b4).toBeGreaterThan(p4);
    expect(s4).toBeGreaterThan(b4);
  });

  it('Admin vs customer audit attribution and cancellation underflow rollback', async () => {
    const parcelId = repo.memory.parcels[0].id;
    const slotId = repo.memory.slots[1].id;
    const socAdminId = repo.memory.profiles.find((p) => p.role_code === 'society_admin')!.id;

    // Society admin books parcel on behalf of customer -> event records society_admin, not customer
    const adminBook = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${society1AdminToken}`)
      .send({ parcelId, slotId });
    expect(adminBook.status).toBe(201);

    const latestEvent = repo.memory.parcelEvents.find((e) => e.parcel_id === parcelId)!;
    expect(latestEvent.actor_id).toBe(socAdminId);
    expect(latestEvent.actor_role).toBe('society_admin');

    // Simulate corrupted slot counter (booked_count = 0) -> cancellation aborts with 409 & preserves confirmed booking
    const slot = repo.memory.slots.find((s) => s.id === slotId)!;
    slot.booked_count = 0;

    const failCancel = await request(app)
      .delete(`/api/v1/delivery-bookings/${adminBook.body.booking.booking_id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(failCancel.status).toBe(409);

    const bookingAfter = repo.memory.bookings.find((b) => b.id === adminBook.body.booking.booking_id)!;
    expect(bookingAfter.status).toBe('confirmed');
  });

  it('Restores exact prior parcel status (Stored, Ready for delivery, Delivery attempted) after scheduling & rescheduling cancellation', async () => {
    const slotA = repo.memory.slots[1].id;
    const slotB = repo.memory.slots[2].id;

    for (const priorStatus of ['Stored', 'Ready for delivery', 'Delivery attempted'] as const) {
      const p = await repo.createParcel({
        internal_parcel_code: `PB-PRIOR-${priorStatus.slice(0, 3).toUpperCase()}`,
        external_tracking_id: `TRK-PRIOR-${priorStatus}`,
        customer_id: customerId,
        society_id: society1Id,
        unit_id: null,
        hub_id: hub1Id,
        courier_name: 'DemoCourier',
        ecommerce_platform: null,
        description: `Prior status ${priorStatus}`,
        weight_kg: 1,
        storage_location: 'R5',
        current_status: priorStatus,
        arrived_at: new Date().toISOString(),
        delivered_at: null,
        is_demo: true,
      });

      const book1 = await request(app)
        .post('/api/v1/delivery-bookings')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ parcelId: p.id, slotId: slotA });
      expect(book1.status).toBe(201);

      // Reschedule once to verify intermediate 'Delivery scheduled' -> 'Delivery scheduled' is skipped
      const resched = await request(app)
        .patch(`/api/v1/delivery-bookings/${book1.body.booking.booking_id}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ slotId: slotB });
      expect(resched.status).toBe(200);

      const cancel = await request(app)
        .delete(`/api/v1/delivery-bookings/${resched.body.booking.booking_id}`)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(cancel.status).toBe(200);

      const updatedParcel = repo.memory.parcels.find((x) => x.id === p.id)!;
      expect(updatedParcel.current_status).toBe(priorStatus);
    }
  });

  it('Rejects unknown/mismatched actor UUID, already-started slots, and cancellation of Out for delivery / Delivered parcels', async () => {
    // 1. Unknown / mismatched auth_user_id (not matching profiles.id) rejected
    const fakeAuthUserId = uuidv4();
    const unknownToken = signAuthToken({
      sub: fakeAuthUserId,
      email: 'unknown@example.com',
      role: 'society_admin',
      societyId: society1Id,
    });
    const unknownRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${unknownToken}`)
      .send({ parcelId: repo.memory.parcels[0].id, slotId: repo.memory.slots[1].id });
    expect(unknownRes.status).toBe(403);

    // 2. Slot whose start_time has already passed (even if end_time is in the future) is rejected
    const pastStart = new Date(Date.now() - 3600 * 1000);
    const futureEnd = new Date(Date.now() + 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const inProgressSlot = await repo.createSlot({
      hub_id: hub1Id,
      society_id: society1Id,
      slot_date: pastStart.toISOString().slice(0, 10),
      start_time: `${pad(pastStart.getUTCHours())}:${pad(pastStart.getUTCMinutes())}:00`,
      end_time: `${pad(futureEnd.getUTCHours())}:${pad(futureEnd.getUTCMinutes())}:00`,
      timezone: 'UTC',
      max_capacity: 5,
      staff_available: 1,
      is_active: true,
      is_demo: true,
    });
    if (pastStart.toISOString().slice(0, 10) === futureEnd.toISOString().slice(0, 10)) {
      const startedRes = await request(app)
        .post('/api/v1/delivery-bookings')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ parcelId: repo.memory.parcels[0].id, slotId: inProgressSlot.id });
      expect(startedRes.status).toBe(400);
    }

    // 3. Cancellation rejected once parcel is Out for delivery or Delivered; booking & slot remain untouched
    const booking = repo.memory.bookings[0];
    const parcel = repo.memory.parcels.find((p) => p.id === booking.parcel_id)!;
    const slot = repo.memory.slots.find((s) => s.id === booking.slot_id)!;
    const eventsBefore = repo.memory.parcelEvents.length;
    const bookedBefore = slot.booked_count;

    parcel.current_status = 'Out for delivery';
    const cancelOut = await request(app)
      .delete(`/api/v1/delivery-bookings/${booking.id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(cancelOut.status).toBe(400);
    expect(booking.status).toBe('confirmed');
    expect(slot.booked_count).toBe(bookedBefore);
    expect(parcel.current_status).toBe('Out for delivery');
    expect(repo.memory.parcelEvents.length).toBe(eventsBefore);

    parcel.current_status = 'Delivered';
    const cancelDel = await request(app)
      .delete(`/api/v1/delivery-bookings/${booking.id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(cancelDel.status).toBe(400);
    expect(booking.status).toBe('confirmed');
    expect(slot.booked_count).toBe(bookedBefore);
  });

  it('Static SQL Audit & Policy Evaluation: verifies 0004 storage authorization (active profile, path validation, society_admin upload)', () => {
    const sql0004 = fs.readFileSync(
      path.resolve(__dirname, '../../../database/migrations/202611250004_cancel_booking_and_storage.sql'),
      'utf8'
    );
    const schemaSql = fs.readFileSync(
      path.resolve(__dirname, '../../../database/schema.sql'),
      'utf8'
    );

    // Static SQL assertions on migration 0004 and synchronized schema.sql
    expect(sql0004).toContain('v_profile_id := public.current_profile_id();');
    expect(sql0004).toContain('AND is_active = TRUE;');
    expect(sql0004).toContain('pg_catalog.array_length(v_parts, 1) <> 2');
    expect(sql0004).toContain("v_filename IN ('', '.', '..')");
    expect(sql0004).toContain("public.current_role_code() IN ('super_admin', 'society_admin', 'hub_manager', 'delivery_personnel')");
    expect(schemaSql.replace(/\r\n/g, '\n')).toContain(sql0004.replace(/\r\n/g, '\n').trim());

    // Active-profile check must precede super_admin, society_staff, and driver checks
    const activeCheckIdx = sql0004.indexOf('AND is_active = TRUE;');
    const superAdminIdx = sql0004.indexOf('IF public.is_super_admin() THEN');
    const staffIdx = sql0004.indexOf('IF public.is_society_staff_of(v_parcel.society_id) THEN');
    const driverIdx = sql0004.indexOf("IF public.current_role_code() = 'delivery_personnel'");
    expect(activeCheckIdx).toBeGreaterThan(-1);
    expect(superAdminIdx).toBeGreaterThan(activeCheckIdx);
    expect(staffIdx).toBeGreaterThan(activeCheckIdx);
    expect(driverIdx).toBeGreaterThan(activeCheckIdx);

    // Local policy-model simulation (NOT live PostgreSQL execution)
    const parcelId = repo.memory.parcels[0].id;
    const parcelSocietyId = repo.memory.parcels[0].society_id;
    const otherSocietyId = society2Id;
    const assignedDriverProfileId = repo.memory.profiles.find((p) => p.role_code === 'delivery_personnel')!.id;
    const unassignedDriverProfileId = uuidv4();

    type MockProfile = { id: string; role_code: string; society_id: string | null; is_active: boolean };
    const evalCanAccessParcelProof = (actor: MockProfile | null, objectName: string): boolean => {
      if (!actor || !actor.is_active) return false;
      if (!objectName || objectName.trim().length === 0) return false;
      if (!/^parcels\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/\\]+$/i.test(objectName)) {
        return false;
      }
      const segments = objectName.split('/');
      if (segments.length !== 3 || segments[0] !== 'parcels') return false;
      const filename = segments[2];
      if (!filename || filename === '.' || filename === '..') return false;

      const targetParcel = repo.memory.parcels.find((p) => p.id === segments[1]);
      if (!targetParcel) return false;

      if (actor.role_code === 'super_admin') return true;
      if ((actor.role_code === 'society_admin' || actor.role_code === 'hub_manager') && actor.society_id === targetParcel.society_id) {
        return true;
      }
      if (actor.role_code === 'delivery_personnel' && actor.id === assignedDriverProfileId && targetParcel.id === parcelId) {
        return true;
      }
      return false;
    };

    const evalUploadPolicy = (actor: MockProfile | null, objectName: string): boolean => {
      if (!actor) return false;
      if (!['super_admin', 'society_admin', 'hub_manager', 'delivery_personnel'].includes(actor.role_code)) return false;
      return evalCanAccessParcelProof(actor, objectName);
    };

    const validPath = `parcels/${parcelId}/proof.jpg`;

    // 1. Active super admin -> allowed (read & upload)
    const activeSuper: MockProfile = { id: uuidv4(), role_code: 'super_admin', society_id: null, is_active: true };
    expect(evalCanAccessParcelProof(activeSuper, validPath)).toBe(true);
    expect(evalUploadPolicy(activeSuper, validPath)).toBe(true);

    // 2. Inactive super admin -> denied
    const inactiveSuper: MockProfile = { id: uuidv4(), role_code: 'super_admin', society_id: null, is_active: false };
    expect(evalCanAccessParcelProof(inactiveSuper, validPath)).toBe(false);
    expect(evalUploadPolicy(inactiveSuper, validPath)).toBe(false);

    // 3. Active society admin in own society -> allowed
    const ownSocAdmin: MockProfile = { id: uuidv4(), role_code: 'society_admin', society_id: parcelSocietyId, is_active: true };
    expect(evalCanAccessParcelProof(ownSocAdmin, validPath)).toBe(true);
    expect(evalUploadPolicy(ownSocAdmin, validPath)).toBe(true);

    // 4. Society admin from another society -> denied
    const otherSocAdmin: MockProfile = { id: uuidv4(), role_code: 'society_admin', society_id: otherSocietyId, is_active: true };
    expect(evalCanAccessParcelProof(otherSocAdmin, validPath)).toBe(false);
    expect(evalUploadPolicy(otherSocAdmin, validPath)).toBe(false);

    // 5. Active hub manager in own society -> allowed
    const ownHubMgr: MockProfile = { id: uuidv4(), role_code: 'hub_manager', society_id: parcelSocietyId, is_active: true };
    expect(evalCanAccessParcelProof(ownHubMgr, validPath)).toBe(true);
    expect(evalUploadPolicy(ownHubMgr, validPath)).toBe(true);

    // 6. Driver assigned to parcel -> allowed
    const assignedDriver: MockProfile = { id: assignedDriverProfileId, role_code: 'delivery_personnel', society_id: parcelSocietyId, is_active: true };
    expect(evalCanAccessParcelProof(assignedDriver, validPath)).toBe(true);
    expect(evalUploadPolicy(assignedDriver, validPath)).toBe(true);

    // 7. Driver not assigned to parcel -> denied
    const unassignedDriver: MockProfile = { id: unassignedDriverProfileId, role_code: 'delivery_personnel', society_id: parcelSocietyId, is_active: true };
    expect(evalCanAccessParcelProof(unassignedDriver, validPath)).toBe(false);
    expect(evalUploadPolicy(unassignedDriver, validPath)).toBe(false);

    // 8. Inactive driver -> denied
    const inactiveDriver: MockProfile = { id: assignedDriverProfileId, role_code: 'delivery_personnel', society_id: parcelSocietyId, is_active: false };
    expect(evalCanAccessParcelProof(inactiveDriver, validPath)).toBe(false);
    expect(evalUploadPolicy(inactiveDriver, validPath)).toBe(false);

    // 9. Missing profile -> denied
    expect(evalCanAccessParcelProof(null, validPath)).toBe(false);
    expect(evalUploadPolicy(null, validPath)).toBe(false);

    // 10. Invalid UUID -> denied
    expect(evalCanAccessParcelProof(activeSuper, 'parcels/not-a-uuid/proof.jpg')).toBe(false);

    // 11. Missing parcel -> denied
    expect(evalCanAccessParcelProof(activeSuper, `parcels/${uuidv4()}/proof.jpg`)).toBe(false);

    // 12. Malformed and nested object paths -> denied
    expect(evalCanAccessParcelProof(activeSuper, `other/${parcelId}/proof.jpg`)).toBe(false);
    expect(evalCanAccessParcelProof(activeSuper, `parcels/${parcelId}/nested/proof.jpg`)).toBe(false);
    expect(evalCanAccessParcelProof(activeSuper, `parcels/${parcelId}/`)).toBe(false);
    expect(evalCanAccessParcelProof(activeSuper, `parcels/${parcelId}/..`)).toBe(false);
    expect(evalCanAccessParcelProof(activeSuper, `/parcels/${parcelId}/proof.jpg`)).toBe(false);
  });

  it('Maps FORBIDDEN_ACTOR_NOT_FOUND from reserve_delivery_slot RPC to HTTP 403', async () => {
    const prevDriver = env.storageDriver;
    const rpcMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'FORBIDDEN_ACTOR_NOT_FOUND' },
    });
    const spy = vi.spyOn(supabaseConfig, 'getSupabaseAdmin').mockReturnValue({
      rpc: rpcMock,
    } as unknown as ReturnType<typeof supabaseConfig.getSupabaseAdmin>);

    try {
      (env as { storageDriver: 'supabase' | 'memory' }).storageDriver = 'supabase';
      await expect(
        repo.reserveSlotAtomic({
          parcelId: repo.memory.parcels[0].id,
          customerId,
          slotId: repo.memory.slots[1].id,
          actorId: uuidv4(),
        })
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
      expect(rpcMock).toHaveBeenCalledWith('reserve_delivery_slot', expect.any(Object));
    } finally {
      (env as { storageDriver: 'supabase' | 'memory' }).storageDriver = prevDriver;
      spy.mockRestore();
    }
  });
});
