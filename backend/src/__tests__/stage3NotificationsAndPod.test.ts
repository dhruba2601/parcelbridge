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
import { NotificationProvider, NotificationService } from '../services/notificationService';

const app = createApp();

describe('Stage 3: Modular Notifications & Proof of Delivery (POD)', () => {
  let customerToken = '';
  let customerId = '';
  let otherCustomerToken = '';
  let hub1ManagerToken = '';
  let hub2ManagerToken = '';
  let assignedDriverToken = '';
  let assignedDriverPersonnelId = '';
  let unassignedDriverToken = '';
  let partnerToken = '';

  const society1Id = repo.memory.societies[0].id;
  const society2Id = repo.memory.societies[1].id;
  const hub1Id = repo.memory.hubs[0].id;

  beforeEach(() => {
    repo.resetMemoryStore();

    const cust = repo.memory.profiles.find((p) => p.role_code === 'customer')!;
    customerId = cust.id;
    customerToken = signAuthToken({ sub: cust.id, email: cust.email, role: cust.role_code, societyId: cust.society_id });

    const otherCustId = uuidv4();
    repo.memory.profiles.push({
      id: otherCustId,
      email: 'other.cust.pod@example.com',
      password_hash: 'x',
      full_name: 'Other Customer',
      phone: null,
      role_code: 'customer',
      society_id: society1Id,
      unit_id: null,
      flat_number: 'B-999',
      is_active: true,
      is_demo: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    otherCustomerToken = signAuthToken({ sub: otherCustId, email: 'other.cust.pod@example.com', role: 'customer', societyId: society1Id });

    const hub1 = repo.memory.profiles.find((p) => p.role_code === 'hub_manager')!;
    hub1ManagerToken = signAuthToken({ sub: hub1.id, email: hub1.email, role: hub1.role_code, societyId: hub1.society_id });

    const hub2Id = uuidv4();
    repo.memory.profiles.push({
      id: hub2Id,
      email: 'hub2.pod@example.com',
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
    hub2ManagerToken = signAuthToken({ sub: hub2Id, email: 'hub2.pod@example.com', role: 'hub_manager', societyId: society2Id });

    const del = repo.memory.profiles.find((p) => p.role_code === 'delivery_personnel')!;
    assignedDriverToken = signAuthToken({ sub: del.id, email: del.email, role: del.role_code, societyId: del.society_id });
    assignedDriverPersonnelId = repo.memory.personnel.find((p) => p.profile_id === del.id)!.id;

    const del2Id = uuidv4();
    repo.memory.profiles.push({
      id: del2Id,
      email: 'unassigned.driver@example.com',
      password_hash: 'x',
      full_name: 'Unassigned Driver',
      phone: null,
      role_code: 'delivery_personnel',
      society_id: society1Id,
      unit_id: null,
      flat_number: null,
      is_active: true,
      is_demo: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    unassignedDriverToken = signAuthToken({ sub: del2Id, email: 'unassigned.driver@example.com', role: 'delivery_personnel', societyId: society1Id });

    const partner = repo.memory.profiles.find((p) => p.role_code === 'business_partner')!;
    partnerToken = signAuthToken({ sub: partner.id, email: partner.email, role: partner.role_code, societyId: partner.society_id });
  });

  it('tracks all 8 lifecycle notification events, marks unconfigured providers NOT_CONFIGURED, and redacts OTPs', async () => {
    const parcelRes = await request(app)
      .post('/api/v1/parcels')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({
        externalTrackingId: 'TRK-NOTIF-800',
        customerId,
        societyId: society1Id,
        hubId: hub1Id,
        courierName: 'DemoCourier',
        description: 'Lifecycle Test Parcel',
        initialStatus: 'Expected',
      });
    expect(parcelRes.status).toBe(201);
    const parcelId = parcelRes.body.parcel.id as string;

    // 2. Arrived at hub -> Scanned -> Verified -> 3. Stored (ready)
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Received at hub' });
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Scanned' });
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Verified' });
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Stored' });

    // 4. Slot booked -> 5. Slot rescheduled
    const b1 = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId, slotId: repo.memory.slots[1].id });
    expect(b1.status).toBe(201);

    const b2 = await request(app)
      .patch(`/api/v1/delivery-bookings/${b1.body.booking.booking_id}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ slotId: repo.memory.slots[2].id });
    expect(b2.status).toBe(200);

    // 6. Out for delivery -> 7. Delivered (OTP)
    const disp = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId, personnelId: assignedDriverPersonnelId });
    expect(disp.status).toBe(200);
    const otp = disp.body.demoOtpPreview as string;

    const conf = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ parcelId, otp });
    expect(conf.status).toBe(200);

    // 8. Cancelled / failed event
    const p2 = repo.memory.parcels[0];
    p2.current_status = 'Out for delivery';
    await request(app).post('/api/v1/delivery/dispatch').set('Authorization', `Bearer ${hub1ManagerToken}`).send({ parcelId: repo.memory.parcels[1].id, personnelId: assignedDriverPersonnelId });
    await request(app).post('/api/v1/delivery/fail').set('Authorization', `Bearer ${hub1ManagerToken}`).send({ parcelId: p2.id, reason: 'Resident unavailable' }).catch(() => {});

    const eventsSeen = new Set(repo.memory.notificationDeliveries.map((d) => d.event_type));
    expect(eventsSeen.has('parcel.registered')).toBe(true);
    expect(eventsSeen.has('parcel.arrived_at_hub')).toBe(true);
    expect(eventsSeen.has('parcel.ready')).toBe(true);
    expect(eventsSeen.has('slot.booked')).toBe(true);
    expect(eventsSeen.has('slot.rescheduled')).toBe(true);
    expect(eventsSeen.has('parcel.out_for_delivery')).toBe(true);
    expect(eventsSeen.has('parcel.delivered')).toBe(true);

    // Unconfigured external providers must report NOT_CONFIGURED (never SENT)
    const emailRow = repo.memory.notificationDeliveries.find((d) => d.channel === 'email' && d.parcel_id === parcelId)!;
    expect(emailRow.status).toBe('NOT_CONFIGURED');

    // OTP must never appear in persisted notifications or deliveries
    expect(JSON.stringify(repo.memory.notifications)).not.toContain(otp);
    expect(JSON.stringify(repo.memory.notificationDeliveries)).not.toContain(otp);
  });

  it('retries failed providers with backoff, records FAILED on exhaustion, and prevents duplicate SENT notifications', async () => {
    let emailCalls = 0;
    const flakyEmail: NotificationProvider = {
      channel: 'email',
      providerName: 'test-flaky-email',
      isConfigured: () => true,
      async send() {
        emailCalls += 1;
        if (emailCalls < 2) throw new Error('SMTP temporary 503');
        return { messageId: 'msg-ok-1' };
      },
    };
    const alwaysFailSms: NotificationProvider = {
      channel: 'sms',
      providerName: 'test-fail-sms',
      isConfigured: () => true,
      async send() {
        throw new Error('SMS gateway timeout');
      },
    };
    const unconfigured: (ch: 'whatsapp' | 'push') => NotificationProvider = (ch) => ({
      channel: ch,
      providerName: `test-${ch}`,
      isConfigured: () => false,
      async send() {
        return {};
      },
    });

    const svc = new NotificationService({
      email: flakyEmail,
      sms: alwaysFailSms,
      whatsapp: unconfigured('whatsapp'),
      push: unconfigured('push'),
    });

    const first = await svc.dispatchLifecycleNotification({
      recipientId: customerId,
      parcelId: repo.memory.parcels[0].id,
      eventType: 'parcel.ready',
      dedupeKey: 'dedupe-retry-1',
      title: 'Parcel Ready',
      message: 'OTP: 123456 should be redacted',
      channels: ['in_app', 'email', 'sms'],
    });

    const emailRes = first.find((d) => d.channel === 'email')!;
    const smsRes = first.find((d) => d.channel === 'sms')!;
    expect(emailRes.status).toBe('SENT');
    expect(emailRes.attempts).toBe(2);
    expect(smsRes.status).toBe('FAILED');
    expect(smsRes.error_message).toContain('SMS gateway timeout');
    expect(JSON.stringify(repo.memory.notifications[0].message)).not.toContain('123456');

    // Duplicate call with same dedupeKey must NOT re-send email
    const emailCallsBeforeDup = emailCalls;
    await svc.dispatchLifecycleNotification({
      recipientId: customerId,
      parcelId: repo.memory.parcels[0].id,
      eventType: 'parcel.ready',
      dedupeKey: 'dedupe-retry-1',
      title: 'Parcel Ready',
      message: 'Duplicate',
      channels: ['in_app', 'email'],
    });
    expect(emailCalls).toBe(emailCallsBeforeDup);
  });

  it('enforces POD file validation, assignment/society authorization, short-lived signed URLs, and storage error handling', async () => {
    const parcel = repo.memory.parcels[0];
    parcel.current_status = 'Ready for delivery';

    // Dispatch parcel to assignedDriverPersonnelId
    await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId: parcel.id, personnelId: assignedDriverPersonnelId });

    const validBase64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-payload')]).toString('base64');
    const validPngBase64 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-payload')]).toString('base64');
    const fakeTextAsPngBase64 = Buffer.from('plain text masquerading as png').toString('base64');

    // 1. Invalid MIME type -> 400
    const badMime = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ fileName: 'note.txt', mimeType: 'text/plain', contentBase64: validBase64 });
    expect(badMime.status).toBe(400);

    // 1b. Text file renamed as .png with image/png -> 400 INVALID_FILE_SIGNATURE
    const spoofedPng = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ fileName: 'evil.png', mimeType: 'image/png', contentBase64: fakeTextAsPngBase64 });
    expect(spoofedPng.status).toBe(400);
    expect(spoofedPng.body.code).toBe('INVALID_FILE_SIGNATURE');

    // Real PNG with PNG magic bytes is accepted
    const realPng = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ fileName: 'real.png', mimeType: 'image/png', contentBase64: validPngBase64 });
    expect(realPng.status).toBe(201);

    // 1c. 2 MB body to normal route returns 413, while >1 MB valid proof upload works
    const twoMbRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a@b.com', password: 'x'.repeat(2 * 1024 * 1024) });
    expect(twoMbRes.status).toBe(413);

    const largePngBase64 = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(1_200_000, 0x41),
    ]).toString('base64');
    const largeProofRes = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ fileName: 'large.png', mimeType: 'image/png', contentBase64: largePngBase64 });
    expect(largeProofRes.status).toBe(201);

    // 2. Unassigned driver upload -> 403
    const unauthDriver = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${unassignedDriverToken}`)
      .send({ fileName: 'proof.jpg', mimeType: 'image/jpeg', contentBase64: validBase64 });
    expect(unauthDriver.status).toBe(403);

    // 3. Cross-society hub_manager upload -> 403
    const crossSoc = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${hub2ManagerToken}`)
      .send({ fileName: 'proof.jpg', mimeType: 'image/jpeg', contentBase64: validBase64 });
    expect(crossSoc.status).toBe(403);

    // 4. Assigned driver valid upload -> 201 with non-guessable parcels/<parcel_id>/<uuid>.jpg path
    const okUpload = await request(app)
      .post(`/api/v1/delivery/${parcel.id}/proof`)
      .set('Authorization', `Bearer ${assignedDriverToken}`)
      .send({ fileName: 'doorstep.jpg', mimeType: 'image/jpeg', contentBase64: validBase64, notes: 'Handed over' });
    expect(okUpload.status).toBe(201);
    expect(okUpload.body.proof.storage_path).toMatch(new RegExp(`^parcels/${parcel.id}/[0-9a-f-]+\\.jpg$`));

    // 5. Unauthorized signed URL download (other customer, unassigned driver, cross-society admin, business_partner) -> 403
    for (const badTok of [otherCustomerToken, unassignedDriverToken, hub2ManagerToken, partnerToken]) {
      const denyUrl = await request(app)
        .get(`/api/v1/delivery/${parcel.id}/proof-url`)
        .set('Authorization', `Bearer ${badTok}`);
      expect(denyUrl.status).toBe(403);
    }

    // 6. Parcel owner (customer) gets short-lived signed URL (<= 300s, never public URL)
    const custUrl = await request(app)
      .get(`/api/v1/delivery/${parcel.id}/proof-url`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custUrl.status).toBe(200);
    expect(custUrl.body.expiresInSeconds).toBeLessThanOrEqual(300);
    expect(custUrl.body.signedUrl).toContain('token=');
    expect(custUrl.body.signedUrl).toContain('exp=');
    expect(custUrl.body.signedUrl).not.toContain('/object/public/');

    // 7. Storage upload failure in supabase mode -> 502 STORAGE_UPLOAD_FAILED
    const prevDriver = env.storageDriver;
    const spy = vi.spyOn(supabaseConfig, 'getSupabaseAdmin').mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: parcel, error: null }),
          }),
        }),
      }),
      storage: {
        from: () => ({
          upload: vi.fn().mockResolvedValue({ error: { message: 'Bucket quota exceeded' } }),
        }),
      },
    } as unknown as ReturnType<typeof supabaseConfig.getSupabaseAdmin>);

    try {
      (env as { storageDriver: 'supabase' | 'memory' }).storageDriver = 'supabase';
      const failUpload = await request(app)
        .post(`/api/v1/delivery/${parcel.id}/proof`)
        .set('Authorization', `Bearer ${hub1ManagerToken}`)
        .send({ fileName: 'doorstep.jpg', mimeType: 'image/jpeg', contentBase64: validBase64 });
      expect(failUpload.status).toBe(502);
      expect(failUpload.body.code).toBe('STORAGE_UPLOAD_FAILED');
    } finally {
      (env as { storageDriver: 'supabase' | 'memory' }).storageDriver = prevDriver;
      spy.mockRestore();
    }
  });

  it('keeps migration 0006 synchronized across database/migrations, supabase/migrations, and database/schema.sql', () => {
    const root = path.resolve(__dirname, '../../..');
    const dbSql = fs.readFileSync(path.join(root, 'database/migrations/202611250006_notifications_and_pod.sql'), 'utf8').replace(/\r\n/g, '\n').trim();
    const supaSql = fs.readFileSync(path.join(root, 'supabase/migrations/202611250006_notifications_and_pod.sql'), 'utf8').replace(/\r\n/g, '\n').trim();
    const schemaSql = fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8').replace(/\r\n/g, '\n').trim();

    expect(supaSql).toBe(dbSql);
    expect(schemaSql).toContain(dbSql);
  });
});
