import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { repo } from '../db/repository';
import { signWebhookPayload } from '../utils/crypto';

const app = createApp();

describe('PARCELBRIDGE API Integration, Auth & RBAC Tests', () => {
  beforeEach(() => {
    repo.resetMemoryStore();
  });

  it('GET /api/v1/health returns ok', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('registers a customer, logs in, and enforces IDOR protection on parcels', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'newresident@example.com',
      password: 'SecurePassword123!',
      fullName: 'New Resident',
      societyCode: repo.memory.societies[0].code,
      flatNumber: 'C-301',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();

    const otherToken = reg.body.token;
    const demoParcelId = repo.memory.parcels[0].id;

    // Customer cannot view another customer's parcel
    const forbiddenRes = await request(app)
      .get(`/api/v1/parcels/${demoParcelId}`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(forbiddenRes.status).toBe(403);

    // Customer cannot access admin dashboard
    const adminRes = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${otherToken}`);
    expect(adminRes.status).toBe(403);
  });

  it('completes full parcel dispatch + OTP handover confirmation flow', async () => {
    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'admin.demo@parcelbridge.io',
      password: 'DemoPass@2026',
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token;

    const deliveryLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'delivery.demo@parcelbridge.io',
      password: 'DemoPass@2026',
    });
    expect(deliveryLogin.status).toBe(200);
    const deliveryToken = deliveryLogin.body.token;

    const parcelId = repo.memory.parcels[1].id;
    const personnelId = repo.memory.personnel[0].id;

    const dispatch = await request(app)
      .post('/api/v1/delivery/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parcelId, personnelId, routeNotes: 'Tower A Lift 2' });
    expect(dispatch.status).toBe(200);
    const otp = dispatch.body.demoOtpPreview;
    expect(otp).toMatch(/^\d{6}$/);

    // Wrong OTP fails
    const badConfirm = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${deliveryToken}`)
      .send({ parcelId, otp: '000000' });
    expect(badConfirm.status).toBe(400);

    // Correct OTP succeeds
    const goodConfirm = await request(app)
      .post('/api/v1/delivery/confirm')
      .set('Authorization', `Bearer ${deliveryToken}`)
      .send({ parcelId, otp });
    expect(goodConfirm.status).toBe(200);
    expect(goodConfirm.body.status).toBe('Delivered');
  });

  it('verifies partner webhook HMAC signatures', async () => {
    const { createPartnerWithCredentials } = await import('../services/integrationService');
    const { credentials } = await createPartnerWithCredentials({
      name: 'BlueDart (Test)',
      code: 'BLUEDART',
      integrationStatus: 'sandbox',
    });

    const payload = {
      partnerCode: 'BLUEDART',
      externalTrackingId: 'DEMO-AMZ-884120',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    };
    const raw = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `sha256=${signWebhookPayload(ts, raw, credentials.webhookSecret)}`;

    const badRes = await request(app).post('/api/v1/webhooks/courier-event').send(payload);
    expect(badRes.status).toBe(401);

    const goodRes = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', 'BLUEDART')
      .set('X-ParcelBridge-Timestamp', ts)
      .set('X-ParcelBridge-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(raw);
    expect(goodRes.status).toBe(200);
    expect(goodRes.body.processed).toBe(true);
  });

  it('rejects a 2 MB JSON body on a normal route with 413', async () => {
    const oversizedPayload = { data: 'a'.repeat(2 * 1024 * 1024) };
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send(oversizedPayload);
    expect(res.status).toBe(413);
  });

  it('rejects a webhook from a partner with no stored secret with WEBHOOK_SECRET_NOT_CONFIGURED', async () => {
    await repo.createCourierPartner({
      owner_profile_id: null,
      name: 'No Secret Courier',
      code: 'NOSECRET_TEST',
      integration_status: 'sandbox',
      webhook_endpoint: null,
      api_key_prefix: null,
      api_key_hash: null,
      webhook_secret_ciphertext: null,
      allowed_platforms: ['generic'],
      allowed_events: ['parcel.arrived_at_gate'],
      allowed_society_ids: [repo.memory.societies[0].id],
      supported_regions: ['India'],
      is_active: true,
      is_demo: false,
      rotated_at: null,
      revoked_at: null,
    });

    const payload = {
      partnerCode: 'NOSECRET_TEST',
      externalTrackingId: 'DEMO-AMZ-884120',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    };
    const raw = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `sha256=${signWebhookPayload(ts, raw, 'any-secret')}`;

    const res = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', 'NOSECRET_TEST')
      .set('X-ParcelBridge-Timestamp', ts)
      .set('X-ParcelBridge-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(raw);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WEBHOOK_SECRET_NOT_CONFIGURED');
  });
});
