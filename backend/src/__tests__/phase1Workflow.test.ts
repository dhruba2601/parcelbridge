import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { createApp } from '../app';
import { env } from '../config/env';
import { repo } from '../db/repository';
import { signAuthToken } from '../services/authService';

const app = createApp();

describe('Phase 1: Dispatch Authorization, Booking Linkage, Admin Intake & Configurable Rules', () => {
  let customerToken = '';
  let customerId = '';
  let society1AdminToken = '';
  let hub1ManagerToken = '';
  let hub2ManagerToken = '';
  let driver1Token = '';
  let driver1PersonnelId = '';

  const society1Id = repo.memory.societies[0].id;
  const society2Id = repo.memory.societies[1].id;
  const hub1Id = repo.memory.hubs[0].id;
  const hub2Id = repo.memory.hubs[1].id;

  beforeEach(() => {
    repo.resetMemoryStore();

    const cust = repo.memory.profiles.find((p) => p.role_code === 'customer')!;
    customerId = cust.id;
    customerToken = signAuthToken({ sub: cust.id, email: cust.email, role: cust.role_code, societyId: cust.society_id });

    const soc1 = repo.memory.profiles.find((p) => p.role_code === 'society_admin')!;
    society1AdminToken = signAuthToken({ sub: soc1.id, email: soc1.email, role: soc1.role_code, societyId: soc1.society_id });

    const hub1 = repo.memory.profiles.find((p) => p.role_code === 'hub_manager')!;
    hub1ManagerToken = signAuthToken({ sub: hub1.id, email: hub1.email, role: hub1.role_code, societyId: hub1.society_id });

    const hub2MgrId = uuidv4();
    repo.memory.profiles.push({
      id: hub2MgrId,
      email: 'hub2.mgr@example.com',
      password_hash: 'x',
      full_name: 'Hub 2 Manager',
      phone: null,
      role_code: 'hub_manager',
      society_id: society2Id,
      unit_id: null,
      flat_number: null,
      is_active: true,
      is_demo: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    hub2ManagerToken = signAuthToken({ sub: hub2MgrId, email: 'hub2.mgr@example.com', role: 'hub_manager', societyId: society2Id });

    const del = repo.memory.profiles.find((p) => p.role_code === 'delivery_personnel')!;
    driver1Token = signAuthToken({ sub: del.id, email: del.email, role: del.role_code, societyId: del.society_id });
    driver1PersonnelId = repo.memory.personnel.find((p) => p.profile_id === del.id)!.id;
  });

  it('rejects cross-society dispatch BEFORE creating OTP or delivery_assignment records', async () => {
    const parcelId = repo.memory.parcels[0].id;
    const otpCountBefore = repo.memory.otps.length;
    const assignCountBefore = repo.memory.assignments.length;

    const res = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub2ManagerToken}`)
      .send({ parcelId, personnelId: driver1PersonnelId });

    expect(res.status).toBe(403);
    expect(repo.memory.otps.length).toBe(otpCountBefore);
    expect(repo.memory.assignments.length).toBe(assignCountBefore);
  });

  it('rejects dispatch when parcel status cannot transition to Out for delivery without creating OTP or assignment', async () => {
    const parcel = repo.memory.parcels[0];
    parcel.current_status = 'Delivered';
    const otpCountBefore = repo.memory.otps.length;
    const assignCountBefore = repo.memory.assignments.length;

    const res = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId: parcel.id, personnelId: driver1PersonnelId });

    expect(res.status).toBe(400);
    expect(repo.memory.otps.length).toBe(otpCountBefore);
    expect(repo.memory.assignments.length).toBe(assignCountBefore);
  });

  it('links active confirmed booking_id on dispatch and exposes scheduled date/window to driver without OTP hash', async () => {
    const parcel = repo.memory.parcels[0];
    const slot = repo.memory.slots[1];

    const bookRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId: parcel.id, slotId: slot.id, deliveryInstructions: 'Call on arrival' });
    expect(bookRes.status).toBe(201);
    const bookingId = bookRes.body.booking.booking_id;

    const dispatchRes = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId: parcel.id, personnelId: driver1PersonnelId, routeNotes: 'Tower A' });
    expect(dispatchRes.status).toBe(200);
    expect(dispatchRes.body.assignment.booking_id).toBe(bookingId);

    const listRes = await request(app)
      .get('/api/v1/delivery/assignments')
      .set('Authorization', `Bearer ${driver1Token}`);
    expect(listRes.status).toBe(200);
    const item = listRes.body.assignments.find((a: { id: string }) => a.id === dispatchRes.body.assignment.id);
    expect(item).toBeDefined();
    expect(item.booking_id).toBe(bookingId);
    expect(item.slot.slot_date).toBe(slot.slot_date);
    expect(item.slot.start_time).toBe(slot.start_time);
    expect(item.slot.end_time).toBe(slot.end_time);
    expect(item.booking.delivery_instructions).toBe('Call on arrival');
    expect(JSON.stringify(item)).not.toContain('otp_hash');
  });

  it('enforces configurable max reschedule attempts and notice windows', async () => {
    const parcel = repo.memory.parcels[0];
    const slot1 = repo.memory.slots[1];
    const slot2 = repo.memory.slots[2];

    const bookRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId: parcel.id, slotId: slot1.id });
    expect(bookRes.status).toBe(201);

    const prevMax = env.bookingRules.maxRescheduleAttempts;
    try {
      env.bookingRules.maxRescheduleAttempts = 1;
      const r1 = await request(app)
        .patch(`/api/v1/delivery-bookings/${bookRes.body.booking.booking_id}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ slotId: slot2.id });
      expect(r1.status).toBe(200);

      const r2 = await request(app)
        .patch(`/api/v1/delivery-bookings/${r1.body.booking.booking_id}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ slotId: slot1.id });
      expect(r2.status).toBe(400);
      expect(r2.body.code).toBe('MAX_RESCHEDULES_EXCEEDED');
    } finally {
      env.bookingRules.maxRescheduleAttempts = prevMax;
    }

    // Notice window check: slot starting in 10 minutes violates default 30-min cancel notice
    const soonStart = new Date(Date.now() + 10 * 60_000);
    const soonEnd = new Date(Date.now() + 130 * 60_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    if (soonStart.toISOString().slice(0, 10) === soonEnd.toISOString().slice(0, 10)) {
      const soonSlot = await repo.createSlot({
        hub_id: hub1Id,
        society_id: society1Id,
        slot_date: soonStart.toISOString().slice(0, 10),
        start_time: `${pad(soonStart.getUTCHours())}:${pad(soonStart.getUTCMinutes())}:00`,
        end_time: `${pad(soonEnd.getUTCHours())}:${pad(soonEnd.getUTCMinutes())}:00`,
        timezone: 'UTC',
        max_capacity: 5,
        staff_available: 1,
        is_active: true,
        is_demo: true,
      });
      const p2 = await repo.createParcel({
        internal_parcel_code: 'PB-NOTICE-1',
        external_tracking_id: 'TRK-NOTICE-1',
        customer_id: customerId,
        society_id: society1Id,
        unit_id: null,
        hub_id: hub1Id,
        courier_name: 'DemoCourier',
        ecommerce_platform: null,
        description: 'Notice Window Parcel',
        weight_kg: 1,
        storage_location: 'R1',
        current_status: 'Stored',
        arrived_at: new Date().toISOString(),
        delivered_at: null,
        is_demo: true,
      });
      const b2 = await request(app)
        .post('/api/v1/delivery-bookings')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ parcelId: p2.id, slotId: soonSlot.id });
      expect(b2.status).toBe(201);

      const cancelTooLate = await request(app)
        .delete(`/api/v1/delivery-bookings/${b2.body.booking.booking_id}`)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(cancelTooLate.status).toBe(400);
      expect(cancelTooLate.body.code).toBe('CANCELLATION_NOTICE_WINDOW_CLOSED');
    }
  });

  it('scopes /admin/residents to caller society and blocks cross-society parcel registration', async () => {
    const resList = await request(app)
      .get('/api/v1/admin/residents')
      .set('Authorization', `Bearer ${society1AdminToken}`);
    expect(resList.status).toBe(200);
    expect(resList.body.residents.length).toBeGreaterThan(0);
    for (const r of resList.body.residents) {
      expect(r.society_id).toBe(society1Id);
      expect(r.password_hash).toBeUndefined();
    }

    const crossReg = await request(app)
      .post('/api/v1/parcels')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({
        externalTrackingId: 'TRK-CROSS-1',
        customerId,
        societyId: society2Id,
        hubId: hub2Id,
        courierName: 'DemoCourier',
        description: 'Cross society parcel',
      });
    expect(crossReg.status).toBe(403);
  });

  it('sanitizes /admin/users (no password_hash or auth_user_id) and scopes /admin/hubs for hub_manager', async () => {
    const usersRes = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${society1AdminToken}`);
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.users.length).toBeGreaterThan(0);
    for (const u of usersRes.body.users) {
      expect(u.password_hash).toBeUndefined();
      expect(u.auth_user_id).toBeUndefined();
    }

    const crossHub = await request(app)
      .post('/api/v1/admin/hubs')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({
        societyId: society2Id,
        name: 'Unauthorized Hub',
        code: 'HUB-UNAUTH-2',
      });
    expect(crossHub.status).toBe(403);

    const ownHub = await request(app)
      .post('/api/v1/admin/hubs')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({
        name: 'Society 1 Annex Hub',
        code: 'HUB-S1-ANNEX',
      });
    expect(ownHub.status).toBe(201);
    expect(ownHub.body.hub.society_id).toBe(society1Id);
  });

  it('never persists plaintext OTP in notification messages while keeping OTP verification intact', async () => {
    const parcel = repo.memory.parcels[0];
    parcel.current_status = 'Ready for delivery';
    const dispatchRes = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId: parcel.id, personnelId: driver1PersonnelId });
    expect(dispatchRes.status).toBe(200);
    const otp = dispatchRes.body.demoOtpPreview as string;
    expect(otp).toMatch(/^\d{6}$/);

    const otpNotifications = repo.memory.notifications.filter(
      (n) => n.parcel_id === parcel.id && n.category === 'otp_alert'
    );
    expect(otpNotifications.length).toBeGreaterThan(0);
    for (const n of otpNotifications) {
      expect(n.message).not.toContain(otp);
    }

    const confirmRes = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ parcelId: parcel.id, otp });
    expect(confirmRes.status).toBe(200);
  });

  it('keeps database/migrations, supabase/migrations, and database/schema.sql synchronized', () => {
    const root = path.resolve(__dirname, '../../..');
    const schemaSql = fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8').replace(/\r\n/g, '\n').trim();
    const files = [
      '202611250001_initial_schema.sql',
      '202611250002_rls_policies.sql',
      '202611250003_atomic_scheduling_and_triggers.sql',
      '202611250004_cancel_booking_and_storage.sql',
      '202611250005_integrations_and_idempotency.sql',
      '202611250007_society_code_uppercase.sql',
    ];
    for (const f of files) {
      const dbSql = fs.readFileSync(path.join(root, 'database/migrations', f), 'utf8').replace(/\r\n/g, '\n').trim();
      const supaSql = fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8').replace(/\r\n/g, '\n').trim();
      expect(supaSql).toBe(dbSql);
      expect(schemaSql).toContain(dbSql);
    }
  });
});
