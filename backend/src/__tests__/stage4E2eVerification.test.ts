import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { repo } from '../db/repository';
import { signAuthToken } from '../services/authService';
import { signWebhookPayload } from '../utils/crypto';

const app = createApp();

describe('Stage 4: Complete 10-Step End-to-End Platform Verification', () => {
  let superAdminToken = '';
  let hub1ManagerToken = '';
  let customerToken = '';
  let customerId = '';
  let driverToken = '';
  let driverPersonnelId = '';

  const society1Id = repo.memory.societies[0].id;
  const hub1Id = repo.memory.hubs[0].id;

  beforeEach(() => {
    repo.resetMemoryStore();

    const sa = repo.memory.profiles.find((p) => p.role_code === 'super_admin')!;
    superAdminToken = signAuthToken({ sub: sa.id, email: sa.email, role: sa.role_code, societyId: sa.society_id });

    const hub1 = repo.memory.profiles.find((p) => p.role_code === 'hub_manager')!;
    hub1ManagerToken = signAuthToken({ sub: hub1.id, email: hub1.email, role: hub1.role_code, societyId: hub1.society_id });

    const cust = repo.memory.profiles.find((p) => p.role_code === 'customer')!;
    customerId = cust.id;
    customerToken = signAuthToken({ sub: cust.id, email: cust.email, role: cust.role_code, societyId: cust.society_id });

    const del = repo.memory.profiles.find((p) => p.role_code === 'delivery_personnel')!;
    driverToken = signAuthToken({ sub: del.id, email: del.email, role: del.role_code, societyId: del.society_id });
    driverPersonnelId = repo.memory.personnel.find((p) => p.profile_id === del.id)!.id;
  });

  it('executes the complete 10-step E2E workflow from partner intake to POD signed URL and admin audit', async () => {
    // Provision partner
    const partnerRes = await request(app)
      .post('/api/v1/integrations/partners')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'E2E Logistics (Simulated)',
        code: 'E2E_PARTNER',
        integrationStatus: 'sandbox',
        allowedPlatforms: ['flipkart'],
        allowedSocietyIds: [society1Id],
      });
    expect(partnerRes.status).toBe(201);
    const { partner, credentials } = partnerRes.body;

    // 1. Partner creates parcel via authenticated intake (SIMULATED/MOCK FlipkartAdapter)
    const intakeBody = {
      platform: 'flipkart',
      payload: {
        trackingNumber: 'E2E-FK-5501',
        orderId: 'ORD-5501',
        itemTitle: 'E2E Smart Speaker',
        customerId,
        societyId: society1Id,
        hubId: hub1Id,
      },
    };
    const intake1 = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'e2e-intake-5501')
      .send(intakeBody);
    expect(intake1.status).toBe(201);
    const parcelId = intake1.body.parcel.id as string;

    // 2. Duplicate intake request does not create a second parcel
    const countAfterIntake = repo.memory.parcels.length;
    const intake2 = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'e2e-intake-5501')
      .send(intakeBody);
    expect(intake2.status).toBe(200);
    expect(intake2.body.idempotentReplay).toBe(true);
    expect(repo.memory.parcels.length).toBe(countAfterIntake);

    // 3. Parcel arrives at society hub via signed webhook, then stored
    const ts = String(Math.floor(Date.now() / 1000));
    const whRaw = JSON.stringify({
      partnerCode: partner.code,
      eventId: 'e2e-wh-arrived-5501',
      externalTrackingId: 'E2E-FK-5501',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    });
    const whSig = `sha256=${signWebhookPayload(ts, whRaw, credentials.webhookSecret)}`;
    const whRes = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', ts)
      .set('X-ParcelBridge-Signature', whSig)
      .set('Content-Type', 'application/json')
      .send(whRaw);
    expect(whRes.status).toBe(200);
    expect(whRes.body.currentStatus).toBe('Received at hub');

    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Scanned' });
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Verified' });
    await request(app).patch(`/api/v1/parcels/${parcelId}/status`).set('Authorization', `Bearer ${hub1ManagerToken}`).send({ status: 'Stored' });

    // 4. Resident receives lifecycle notifications
    const notifRes = await request(app)
      .get('/api/v1/customer/notifications')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.notifications.some((n: { parcel_id: string }) => n.parcel_id === parcelId)).toBe(true);

    // 5. Resident books and reschedules a delivery slot
    const bookRes = await request(app)
      .post('/api/v1/delivery-bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ parcelId, slotId: repo.memory.slots[1].id, deliveryInstructions: 'Ring bell' });
    expect(bookRes.status).toBe(201);

    const reschedRes = await request(app)
      .patch(`/api/v1/delivery-bookings/${bookRes.body.booking.booking_id}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ slotId: repo.memory.slots[2].id, deliveryInstructions: 'Call on gate' });
    expect(reschedRes.status).toBe(200);
    const finalBookingId = reschedRes.body.booking.booking_id as string;

    // 6. Admin dispatches parcel; delivery executive receives assigned parcel + scheduled window
    const dispatchRes = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${hub1ManagerToken}`)
      .send({ parcelId, personnelId: driverPersonnelId });
    expect(dispatchRes.status).toBe(200);
    expect(dispatchRes.body.assignment.booking_id).toBe(finalBookingId);
    const otp = dispatchRes.body.demoOtpPreview as string;

    const assignRes = await request(app)
      .get('/api/v1/delivery/assignments')
      .set('Authorization', `Bearer ${driverToken}`);
    expect(assignRes.status).toBe(200);
    const driverAssign = assignRes.body.assignments.find((a: { parcel_id: string }) => a.parcel_id === parcelId);
    expect(driverAssign).toBeDefined();
    expect(driverAssign.slot.slot_date).toBe(repo.memory.slots[2].slot_date);

    // 7. OTP is verified -> Delivered
    const confirmRes = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ parcelId, otp });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.status).toBe('Delivered');

    // 8. Proof of Delivery is uploaded
    const podRes = await request(app)
      .post(`/api/v1/delivery/${parcelId}/proof`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({
        fileName: 'e2e-handover.png',
        mimeType: 'image/png',
        contentBase64: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('png-bytes'),
        ]).toString('base64'),
      });
    expect(podRes.status).toBe(201);

    // 9. Customer accesses authorized signed proof URL
    const proofUrlRes = await request(app)
      .get(`/api/v1/delivery/${parcelId}/proof-url`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(proofUrlRes.status).toBe(200);
    expect(proofUrlRes.body.signedUrl).toContain('token=');

    // 10. Admin views parcel, partner, integration, and notification activity
    const [dashRes, partnersRes, eventsRes, delivRes] = await Promise.all([
      request(app).get('/api/v1/admin/dashboard').set('Authorization', `Bearer ${superAdminToken}`),
      request(app).get('/api/v1/integrations/partners').set('Authorization', `Bearer ${superAdminToken}`),
      request(app).get('/api/v1/integrations/events').set('Authorization', `Bearer ${superAdminToken}`),
      request(app).get('/api/v1/admin/notification-deliveries').set('Authorization', `Bearer ${superAdminToken}`),
    ]);
    expect(dashRes.status).toBe(200);
    expect(partnersRes.status).toBe(200);
    expect(eventsRes.status).toBe(200);
    expect(delivRes.status).toBe(200);
    expect(eventsRes.body.events.length).toBeGreaterThanOrEqual(2);
    expect(delivRes.body.deliveries.length).toBeGreaterThan(0);
  });
});
