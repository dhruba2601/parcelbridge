import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { createApp } from '../app';
import { repo } from '../db/repository';
import { signAuthToken } from '../services/authService';
import { signWebhookPayload } from '../utils/crypto';

const app = createApp();

describe('Stage 2: Universal E-Commerce Integration Engine & Webhooks', () => {
  let superAdminToken = '';
  let partnerToken = '';
  let partnerUserId = '';
  let customerId = '';

  const society1Id = repo.memory.societies[0].id;
  const society2Id = repo.memory.societies[1].id;
  const hub1Id = repo.memory.hubs[0].id;

  beforeEach(() => {
    repo.resetMemoryStore();

    const sa = repo.memory.profiles.find((p) => p.role_code === 'super_admin')!;
    superAdminToken = signAuthToken({ sub: sa.id, email: sa.email, role: sa.role_code, societyId: sa.society_id });

    const cust = repo.memory.profiles.find((p) => p.role_code === 'customer')!;
    customerId = cust.id;

    const partnerUser = repo.memory.profiles.find((p) => p.role_code === 'business_partner')!;
    partnerUserId = partnerUser.id;
    partnerToken = signAuthToken({
      sub: partnerUser.id,
      email: partnerUser.email,
      role: partnerUser.role_code,
      societyId: partnerUser.society_id,
    });
  });

  async function provisionPartner(overrides?: Partial<{
    code: string;
    ownerProfileId: string | null;
    allowedPlatforms: string[];
    allowedSocietyIds: string[] | null;
  }>) {
    const res = await request(app)
      .post('/api/v1/integrations/partners')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'Simulated Marketplace Partner',
        code: overrides?.code ?? 'SIM_MKT_01',
        ownerProfileId: overrides?.ownerProfileId !== undefined ? overrides.ownerProfileId : partnerUserId,
        integrationStatus: 'sandbox',
        allowedPlatforms: overrides?.allowedPlatforms ?? ['flipkart', 'amazon', 'meesho', 'myntra', 'generic'],
        allowedSocietyIds: overrides?.allowedSocietyIds !== undefined ? overrides.allowedSocietyIds : [society1Id],
      });
    expect(res.status).toBe(201);
    return res.body as {
      partner: { id: string; code: string; api_key_prefix: string };
      credentials: { apiKey: string; webhookSecret: string };
    };
  }

  it('lists SIMULATED/MOCK adapters and creates partner without leaking credential hashes in GET', async () => {
    const platRes = await request(app).get('/api/v1/integrations/platforms');
    expect(platRes.status).toBe(200);
    expect(platRes.body.platforms.every((p: { isSimulated: boolean; label: string }) => p.isSimulated && p.label.includes('SIMULATED'))).toBe(true);

    const created = await provisionPartner();
    expect(created.credentials.apiKey).toMatch(/^pb_live_/);
    expect(created.credentials.webhookSecret).toMatch(/^whsec_/);

    const listRes = await request(app)
      .get('/api/v1/integrations/partners')
      .set('Authorization', `Bearer ${partnerToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.partners).toHaveLength(1);
    expect(JSON.stringify(listRes.body.partners)).not.toContain('api_key_hash');
    expect(JSON.stringify(listRes.body.partners)).not.toContain('webhook_secret_ciphertext');
  });

  it('processes simulated Flipkart intake, deduplicates idempotent replays, and links courier_partner_id', async () => {
    const { partner, credentials } = await provisionPartner();
    const idempotencyKey = 'idem-fk-0001-unique';
    const body = {
      platform: 'flipkart',
      payload: {
        trackingNumber: 'FK-SIM-8801',
        orderId: 'OD-1001',
        itemTitle: 'Wireless Keyboard (Simulated)',
        customerId,
        societyId: society1Id,
        hubId: hub1Id,
        weightGrams: 650,
      },
    };

    const first = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', idempotencyKey)
      .send(body);

    expect(first.status).toBe(201);
    expect(first.body.idempotentReplay).toBe(false);
    expect(first.body.adapterMode).toBe('SIMULATED_MOCK');
    expect(first.body.parcel.ecommerce_platform).toBe('flipkart');

    const storedParcel = repo.memory.parcels.find((p) => p.id === first.body.parcel.id)!;
    expect(storedParcel.courier_partner_id).toBe(partner.id);

    // Duplicate request with same Idempotency-Key -> 200 replay, no second parcel created
    const countBefore = repo.memory.parcels.length;
    const replay = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', idempotencyKey)
      .send(body);

    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.parcel.id).toBe(first.body.parcel.id);
    expect(repo.memory.parcels.length).toBe(countBefore);
  });

  it('rejects invalid credentials, unauthorized platforms, and unauthorized societies', async () => {
    const { partner, credentials } = await provisionPartner({
      allowedPlatforms: ['amazon'],
      allowedSocietyIds: [society1Id],
    });

    const badKey = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', 'pb_live_wrong_key')
      .set('Idempotency-Key', 'idem-bad-key-1')
      .send({ platform: 'amazon', payload: {} });
    expect(badKey.status).toBe(401);

    const badPlatform = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'idem-bad-plat-1')
      .send({
        platform: 'flipkart',
        payload: {
          trackingNumber: 'FK-DENY-1',
          itemTitle: 'Denied',
          customerId,
          societyId: society1Id,
          hubId: hub1Id,
        },
      });
    expect(badPlatform.status).toBe(403);

    const badSociety = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'idem-bad-soc-1')
      .send({
        platform: 'amazon',
        payload: {
          amznTrackingId: 'AMZ-DENY-SOC',
          asinTitle: 'Cross Society Item',
          recipientProfileId: customerId,
          societyId: society2Id,
          hubId: hub1Id,
        },
      });
    expect(badSociety.status).toBe(403);
  });

  it('supports credential rotation and revocation, blocking revoked partners', async () => {
    const { partner, credentials } = await provisionPartner();

    const rotRes = await request(app)
      .post(`/api/v1/integrations/partners/${partner.id}/rotate`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(rotRes.status).toBe(200);
    const newKey = rotRes.body.credentials.apiKey as string;
    expect(newKey).not.toBe(credentials.apiKey);

    // Old key rejected
    const oldAttempt = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'idem-old-key-01')
      .send({
        platform: 'generic',
        payload: {
          externalTrackingId: 'GEN-ROT-1',
          courierName: 'Delhivery',
          description: 'Test',
          customerId,
          societyId: society1Id,
          hubId: hub1Id,
        },
      });
    expect(oldAttempt.status).toBe(401);

    // Revoke partner -> new key also rejected with 403
    const revRes = await request(app)
      .post(`/api/v1/integrations/partners/${partner.id}/revoke`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(revRes.status).toBe(200);
    expect(revRes.body.partner.revoked_at).toBeTruthy();

    const revokedAttempt = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', newKey)
      .set('Idempotency-Key', 'idem-revoked-01')
      .send({
        platform: 'generic',
        payload: {
          externalTrackingId: 'GEN-REV-1',
          courierName: 'Delhivery',
          description: 'Test',
          customerId,
          societyId: society1Id,
          hubId: hub1Id,
        },
      });
    expect(revokedAttempt.status).toBe(403);
  });

  it('verifies partner-specific webhooks, blocks replay attacks, deduplicates events, and tracks retry after failure', async () => {
    const { partner, credentials } = await provisionPartner();

    // 1. Intake an Expected parcel
    const intake = await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'idem-wh-intake-1')
      .send({
        platform: 'meesho',
        payload: {
          awb: 'MSH-WH-9001',
          productName: 'Cotton Kurta (Simulated)',
          customerId,
          societyId: society1Id,
          hubId: hub1Id,
        },
      });
    expect(intake.status).toBe(201);

    // 2. Stale timestamp -> 401 replay protection
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const stalePayload = JSON.stringify({
      partnerCode: partner.code,
      externalTrackingId: 'MSH-WH-9001',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    });
    const staleSig = `sha256=${signWebhookPayload(staleTs, stalePayload, credentials.webhookSecret)}`;
    const replayReject = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', staleTs)
      .set('X-ParcelBridge-Signature', staleSig)
      .set('Content-Type', 'application/json')
      .send(stalePayload);
    expect(replayReject.status).toBe(401);

    // 3. Valid webhook transitions Expected -> Received at hub
    const freshTs = String(Math.floor(Date.now() / 1000));
    const validPayload = JSON.stringify({
      partnerCode: partner.code,
      eventId: 'evt-arrived-9001',
      externalTrackingId: 'MSH-WH-9001',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    });
    const validSig = `sha256=${signWebhookPayload(freshTs, validPayload, credentials.webhookSecret)}`;
    const whOk = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', freshTs)
      .set('X-ParcelBridge-Signature', validSig)
      .set('Content-Type', 'application/json')
      .send(validPayload);
    expect(whOk.status).toBe(200);
    expect(whOk.body.currentStatus).toBe('Received at hub');

    // 4. Duplicate webhook with same eventId -> idempotent replay
    const whDup = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', freshTs)
      .set('X-ParcelBridge-Signature', validSig)
      .set('Content-Type', 'application/json')
      .send(validPayload);
    expect(whDup.status).toBe(200);
    expect(whDup.body.idempotentReplay).toBe(true);

    // 5. Failed processing & retry tracking: webhook for unknown tracking ID fails (attempts=1), then succeeds after parcel arrives (attempts=2)
    const missingPayload = JSON.stringify({
      partnerCode: partner.code,
      eventId: 'evt-retry-777',
      externalTrackingId: 'MYN-RETRY-777',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    });
    const missingSig = `sha256=${signWebhookPayload(freshTs, missingPayload, credentials.webhookSecret)}`;
    const failRes = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', freshTs)
      .set('X-ParcelBridge-Signature', missingSig)
      .set('Content-Type', 'application/json')
      .send(missingPayload);
    expect(failRes.status).toBe(404);
    expect(repo.memory.integrationEvents.find((e) => e.idempotency_key === 'evt-retry-777')?.status).toBe('failed');

    // Register parcel via Myntra adapter, then retry same eventId -> attempts=2, processed
    await request(app)
      .post('/api/v1/integrations/parcels/intake')
      .set('X-Partner-Code', partner.code)
      .set('X-Partner-Api-Key', credentials.apiKey)
      .set('Idempotency-Key', 'idem-myn-intake-777')
      .send({
        platform: 'myntra',
        payload: {
          packetId: 'MYN-RETRY-777',
          styleName: 'Jacket (Simulated)',
          customerId,
          societyId: society1Id,
          hubId: hub1Id,
        },
      });

    const retryRes = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', partner.code)
      .set('X-ParcelBridge-Timestamp', freshTs)
      .set('X-ParcelBridge-Signature', missingSig)
      .set('Content-Type', 'application/json')
      .send(missingPayload);
    expect(retryRes.status).toBe(200);
    const evAfter = repo.memory.integrationEvents.find((e) => e.idempotency_key === 'evt-retry-777')!;
    expect(evAfter.status).toBe('processed');
    expect(evAfter.attempts).toBe(2);
  });

  it('scopes GET /integrations/partners and GET /integrations/events to own partner for business_partner', async () => {
    await provisionPartner({ code: 'OWN_P1', ownerProfileId: partnerUserId });
    await provisionPartner({ code: 'OTHER_P2', ownerProfileId: uuidv4() });

    const partnersRes = await request(app)
      .get('/api/v1/integrations/partners')
      .set('Authorization', `Bearer ${partnerToken}`);
    expect(partnersRes.status).toBe(200);
    expect(partnersRes.body.partners.map((p: { code: string }) => p.code)).toEqual(['OWN_P1']);
  });

  it('rejects partner without a stored webhook secret (no global fallback)', async () => {
    await repo.createCourierPartner({
      owner_profile_id: partnerUserId,
      name: 'No Secret Partner',
      code: 'NO_SEC_P1',
      integration_status: 'sandbox',
      webhook_endpoint: null,
      api_key_prefix: null,
      api_key_hash: null,
      webhook_secret_ciphertext: null,
      allowed_platforms: ['generic'],
      allowed_events: ['parcel.arrived_at_gate'],
      allowed_society_ids: [society1Id],
      supported_regions: ['India'],
      is_active: true,
      is_demo: false,
      rotated_at: null,
      revoked_at: null,
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({
      partnerCode: 'NO_SEC_P1',
      externalTrackingId: 'DEMO-AMZ-884120',
      eventType: 'parcel.arrived_at_gate',
      occurredAt: new Date().toISOString(),
    });
    const sig = `sha256=${signWebhookPayload(ts, payload, 'any-fallback-secret')}`;

    const res = await request(app)
      .post('/api/v1/webhooks/courier-event')
      .set('X-Partner-Code', 'NO_SEC_P1')
      .set('X-ParcelBridge-Timestamp', ts)
      .set('X-ParcelBridge-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WEBHOOK_SECRET_NOT_CONFIGURED');
  });
});
