import { repo } from '../db/repository';
import { resolvePlatformAdapter } from '../integrations/adapters';
import { AppError } from '../middleware/errorHandler';
import { CourierPartner, ParcelStatus } from '../types';
import {
  decryptPartnerSecret,
  generatePartnerApiKey,
  generatePartnerWebhookSecret,
  verifyPartnerApiKey,
  verifyWebhookSignature,
} from '../utils/crypto';
import { createParcelRecord, transitionParcelStatus } from './parcelService';

export function toSafeCourierPartner(p: CourierPartner) {
  return {
    id: p.id,
    owner_profile_id: p.owner_profile_id,
    name: p.name,
    code: p.code,
    integration_status: p.integration_status,
    webhook_endpoint: p.webhook_endpoint,
    api_key_prefix: p.api_key_prefix,
    allowed_platforms: p.allowed_platforms,
    allowed_events: p.allowed_events,
    allowed_society_ids: p.allowed_society_ids,
    supported_regions: p.supported_regions,
    is_active: p.is_active,
    is_demo: p.is_demo,
    rotated_at: p.rotated_at,
    revoked_at: p.revoked_at,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

export async function createPartnerWithCredentials(input: {
  name: string;
  code: string;
  ownerProfileId?: string | null;
  integrationStatus?: 'planned' | 'sandbox' | 'active' | 'paused';
  webhookEndpoint?: string | null;
  allowedPlatforms?: string[];
  allowedEvents?: string[];
  allowedSocietyIds?: string[] | null;
}) {
  const { apiKey, prefix, apiKeyHash } = generatePartnerApiKey();
  const { secret: webhookSecret, ciphertext } = generatePartnerWebhookSecret();

  const partner = await repo.createCourierPartner({
    owner_profile_id: input.ownerProfileId ?? null,
    name: input.name,
    code: input.code.trim().toUpperCase(),
    integration_status: input.integrationStatus ?? 'sandbox',
    webhook_endpoint: input.webhookEndpoint ?? null,
    api_key_prefix: prefix,
    api_key_hash: apiKeyHash,
    webhook_secret_ciphertext: ciphertext,
    allowed_platforms: input.allowedPlatforms ?? ['generic'],
    allowed_events: input.allowedEvents ?? [
      'parcel.intake',
      'parcel.dispatched',
      'parcel.arrived_at_gate',
      'parcel.cancelled',
    ],
    allowed_society_ids: input.allowedSocietyIds ?? null,
    supported_regions: ['India'],
    is_active: true,
    is_demo: false,
    rotated_at: null,
    revoked_at: null,
  });

  return {
    partner: toSafeCourierPartner(partner),
    credentials: {
      apiKey,
      webhookSecret,
    },
  };
}

export async function rotatePartnerCredentials(partnerId: string) {
  const existing = await repo.findCourierPartnerById(partnerId);
  if (!existing) throw new AppError(404, 'Courier partner not found', 'NOT_FOUND');
  if (existing.revoked_at) {
    throw new AppError(400, 'Cannot rotate credentials for a revoked partner', 'PARTNER_REVOKED');
  }

  const { apiKey, prefix, apiKeyHash } = generatePartnerApiKey();
  const { secret: webhookSecret, ciphertext } = generatePartnerWebhookSecret();
  const updated = await repo.updateCourierPartner(partnerId, {
    api_key_prefix: prefix,
    api_key_hash: apiKeyHash,
    webhook_secret_ciphertext: ciphertext,
    rotated_at: new Date().toISOString(),
  });

  return {
    partner: toSafeCourierPartner(updated),
    credentials: { apiKey, webhookSecret },
  };
}

export async function revokePartner(partnerId: string) {
  const existing = await repo.findCourierPartnerById(partnerId);
  if (!existing) throw new AppError(404, 'Courier partner not found', 'NOT_FOUND');

  const updated = await repo.updateCourierPartner(partnerId, {
    revoked_at: new Date().toISOString(),
    integration_status: 'paused',
    is_active: false,
  });
  return toSafeCourierPartner(updated);
}

function assertPartnerOperational(partner: CourierPartner | undefined): asserts partner is CourierPartner {
  if (!partner) {
    throw new AppError(401, 'Invalid partner credentials', 'PARTNER_AUTH_INVALID');
  }
  if (partner.revoked_at || !partner.is_active || partner.integration_status === 'paused') {
    throw new AppError(403, 'Partner integration is revoked or paused', 'PARTNER_REVOKED');
  }
}

export async function authenticatePartnerApiKey(partnerCode: string, apiKey: string): Promise<CourierPartner> {
  const partner = await repo.findCourierPartnerByCode(partnerCode);
  assertPartnerOperational(partner);
  if (!partner.api_key_hash || !verifyPartnerApiKey(apiKey, partner.api_key_hash)) {
    throw new AppError(401, 'Invalid partner API key', 'PARTNER_AUTH_INVALID');
  }
  return partner;
}

export async function authenticatePartnerWebhook(
  partnerCode: string,
  timestamp: string,
  rawBody: string,
  signature: string
): Promise<CourierPartner> {
  const partner = await repo.findCourierPartnerByCode(partnerCode);
  assertPartnerOperational(partner);

  if (!partner.webhook_secret_ciphertext) {
    throw new AppError(403, 'Partner webhook secret is not configured', 'WEBHOOK_SECRET_NOT_CONFIGURED');
  }

  const secret = decryptPartnerSecret(partner.webhook_secret_ciphertext);

  if (!verifyWebhookSignature(timestamp, rawBody, signature, secret, 300)) {
    throw new AppError(401, 'Invalid or expired webhook signature', 'WEBHOOK_SIGNATURE_INVALID');
  }
  return partner;
}

export async function processPartnerParcelIntake(params: {
  partner: CourierPartner;
  idempotencyKey: string;
  platform: string;
  payload: unknown;
}) {
  const { partner, idempotencyKey, platform, payload } = params;
  const normalizedPlatform = platform.trim().toLowerCase();

  if (!partner.allowed_events.includes('parcel.intake')) {
    throw new AppError(403, 'Partner is not permitted to submit parcel intake', 'PARTNER_EVENT_FORBIDDEN');
  }
  if (!partner.allowed_platforms.includes(normalizedPlatform) && !partner.allowed_platforms.includes('*')) {
    throw new AppError(403, `Partner is not permitted for platform "${normalizedPlatform}"`, 'PARTNER_PLATFORM_FORBIDDEN');
  }

  const adapter = resolvePlatformAdapter(normalizedPlatform);
  const canonical = adapter.normalizeIntake(payload);

  if (partner.allowed_society_ids && partner.allowed_society_ids.length > 0) {
    if (!partner.allowed_society_ids.includes(canonical.societyId)) {
      throw new AppError(403, 'Partner is not authorized for target society', 'PARTNER_SOCIETY_FORBIDDEN');
    }
  }

  const { replay, event } = await repo.beginIntegrationEvent({
    partner_id: partner.id,
    idempotency_key: idempotencyKey,
    source_type: 'intake',
    platform: canonical.platform,
    event_type: 'parcel.intake',
    external_tracking_id: canonical.externalTrackingId,
    request_payload: (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>,
  });

  if (replay) {
    return {
      statusCode: 200,
      idempotentReplay: true,
      eventId: replay.id,
      ...(replay.response_payload ?? {}),
    };
  }

  try {
    const parcel = await createParcelRecord(
      {
        externalTrackingId: canonical.externalTrackingId,
        customerId: canonical.customerId,
        societyId: canonical.societyId,
        hubId: canonical.hubId,
        courierName: canonical.courierName,
        courierPartnerId: partner.id,
        ecommercePlatform: canonical.platform,
        description: canonical.description,
        weightKg: canonical.weightKg,
        storageLocation: canonical.storageLocation,
        initialStatus: canonical.initialStatus,
      },
      {
        sub: partner.owner_profile_id ?? partner.id,
        email: '',
        role: 'business_partner',
        societyId: canonical.societyId,
      }
    );

    const responsePayload = {
      parcel: {
        id: parcel.id,
        internal_parcel_code: parcel.internal_parcel_code,
        external_tracking_id: parcel.external_tracking_id,
        current_status: parcel.current_status,
        ecommerce_platform: parcel.ecommerce_platform,
      },
      adapterMode: canonical.adapterMode,
    };

    await repo.completeIntegrationEvent(event.id, {
      status: 'processed',
      parcel_id: parcel.id,
      response_payload: responsePayload,
    });

    return {
      statusCode: 201,
      idempotentReplay: false,
      eventId: event.id,
      ...responsePayload,
    };
  } catch (err) {
    await repo.completeIntegrationEvent(event.id, {
      status: 'failed',
      error_message: err instanceof Error ? err.message : 'Intake processing failed',
    });
    throw err;
  }
}

export async function processPartnerWebhookEvent(params: {
  partner: CourierPartner;
  idempotencyKey: string;
  payload: {
    partnerCode: string;
    externalTrackingId: string;
    eventType: 'parcel.dispatched' | 'parcel.arrived_at_gate' | 'parcel.cancelled';
    occurredAt: string;
    platform?: string;
    metadata?: Record<string, unknown>;
  };
}) {
  const { partner, idempotencyKey, payload } = params;

  if (!partner.allowed_events.includes(payload.eventType)) {
    throw new AppError(403, `Partner is not permitted for event "${payload.eventType}"`, 'PARTNER_EVENT_FORBIDDEN');
  }

  const { replay, event } = await repo.beginIntegrationEvent({
    partner_id: partner.id,
    idempotency_key: idempotencyKey,
    source_type: 'webhook',
    platform: payload.platform ?? 'generic',
    event_type: payload.eventType,
    external_tracking_id: payload.externalTrackingId,
    request_payload: payload as unknown as Record<string, unknown>,
  });

  if (replay) {
    return {
      statusCode: 200,
      idempotentReplay: true,
      eventId: replay.id,
      ...(replay.response_payload ?? {}),
    };
  }

  try {
    const parcel = await repo.findParcelByTracking(payload.externalTrackingId);
    if (!parcel) {
      throw new AppError(404, `No parcel found for externalTrackingId ${payload.externalTrackingId}`, 'PARCEL_NOT_FOUND');
    }
    if (partner.allowed_society_ids && partner.allowed_society_ids.length > 0) {
      if (!partner.allowed_society_ids.includes(parcel.society_id)) {
        throw new AppError(403, 'Partner is not authorized for parcel society', 'PARTNER_SOCIETY_FORBIDDEN');
      }
    }

    let nextStatus: ParcelStatus = parcel.current_status;
    const actor = {
      sub: partner.owner_profile_id ?? partner.id,
      email: '',
      role: 'business_partner' as const,
      societyId: parcel.society_id,
    };

    if (payload.eventType === 'parcel.arrived_at_gate' && parcel.current_status === 'Expected') {
      const updated = await transitionParcelStatus(
        parcel.id,
        'Received at hub',
        actor,
        `Partner webhook (${partner.code}): parcel arrived at hub`
      );
      nextStatus = updated.current_status;
    } else if (payload.eventType === 'parcel.cancelled' && parcel.current_status !== 'Cancelled') {
      const updated = await transitionParcelStatus(
        parcel.id,
        'Cancelled',
        actor,
        `Partner webhook (${partner.code}): parcel cancelled upstream`
      );
      nextStatus = updated.current_status;
    } else if (payload.eventType === 'parcel.dispatched') {
      await repo.addParcelEvent({
        parcel_id: parcel.id,
        previous_status: parcel.current_status,
        new_status: parcel.current_status,
        actor_id: actor.sub,
        actor_role: 'business_partner',
        location: parcel.hub_id,
        notes: `Partner webhook (${partner.code}): courier dispatched upstream`,
      });
    }

    const responsePayload = {
      processed: true,
      externalTrackingId: payload.externalTrackingId,
      eventType: payload.eventType,
      parcelId: parcel.id,
      currentStatus: nextStatus,
    };

    await repo.completeIntegrationEvent(event.id, {
      status: 'processed',
      parcel_id: parcel.id,
      response_payload: responsePayload,
    });

    return {
      statusCode: 200,
      idempotentReplay: false,
      eventId: event.id,
      ...responsePayload,
    };
  } catch (err) {
    await repo.completeIntegrationEvent(event.id, {
      status: 'failed',
      error_message: err instanceof Error ? err.message : 'Webhook processing failed',
    });
    throw err;
  }
}
