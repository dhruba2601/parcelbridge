import { env } from '../config/env';
import { repo } from '../db/repository';
import { AppError } from '../middleware/errorHandler';
import {
  AuthTokenPayload,
  LifecycleNotificationEvent,
  NotificationChannel,
  NotificationDelivery,
} from '../types';
import { logger } from '../utils/logger';

export interface NotificationPayload {
  recipientId: string;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  parcelId?: string | null;
  eventType: LifecycleNotificationEvent;
  dedupeKey: string;
  title: string;
  message: string;
  channels?: NotificationChannel[];
}

export interface ProviderSendResult {
  status: 'SENT' | 'FAILED' | 'NOT_CONFIGURED';
  providerName: string;
  providerMessageId?: string;
  errorMessage?: string;
  attempts: number;
}

export interface NotificationProvider {
  channel: Exclude<NotificationChannel, 'in_app'>;
  providerName: string;
  isConfigured(): boolean;
  send(input: {
    to: string | null | undefined;
    title: string;
    message: string;
    eventType: LifecycleNotificationEvent;
  }): Promise<{ messageId?: string }>;
}

function redactOtpLikeTokens(text: string): string {
  return text.replace(/\bOTP\s*[:#-]?\s*\d{6}\b/gi, 'OTP [REDACTED]');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeWebhookProvider(
  channel: Exclude<NotificationChannel, 'in_app'>,
  providerName: string,
  getConfig: () => { url: string; apiKey: string }
): NotificationProvider {
  return {
    channel,
    providerName,
    isConfigured() {
      return Boolean(getConfig().url);
    },
    async send(input) {
      const { url, apiKey } = getConfig();
      if (!url) {
        throw new Error(`${channel} provider not configured`);
      }
      if (!input.to && channel !== 'push') {
        throw new Error(`Recipient ${channel} address missing`);
      }
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          channel,
          to: input.to ?? null,
          title: input.title,
          message: input.message,
          eventType: input.eventType,
        }),
      });
      if (!res.ok) {
        throw new Error(`${providerName} responded with HTTP ${res.status}`);
      }
      const data = (await res.json().catch(() => ({}))) as { messageId?: string; id?: string };
      return { messageId: data.messageId || data.id || `${channel}-${Date.now()}` };
    },
  };
}

export const defaultNotificationProviders: Record<
  Exclude<NotificationChannel, 'in_app'>,
  NotificationProvider
> = {
  email: makeWebhookProvider('email', 'env-email-webhook', () => ({
    url: env.notifications.emailWebhookUrl,
    apiKey: env.notifications.emailApiKey,
  })),
  sms: makeWebhookProvider('sms', 'env-sms-webhook', () => ({
    url: env.notifications.smsWebhookUrl,
    apiKey: env.notifications.smsApiKey,
  })),
  whatsapp: makeWebhookProvider('whatsapp', 'env-whatsapp-webhook', () => ({
    url: env.notifications.whatsappWebhookUrl,
    apiKey: env.notifications.whatsappApiKey,
  })),
  push: makeWebhookProvider('push', 'env-push-webhook', () => ({
    url: env.notifications.pushWebhookUrl,
    apiKey: env.notifications.pushApiKey,
  })),
};

async function executeWithRetry(
  provider: NotificationProvider,
  input: {
    to: string | null | undefined;
    title: string;
    message: string;
    eventType: LifecycleNotificationEvent;
  }
): Promise<ProviderSendResult> {
  if (!provider.isConfigured()) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: provider.providerName,
      errorMessage: `${provider.channel} provider is not configured`,
      attempts: 1,
    };
  }

  const maxAttempts = 1 + env.notifications.maxRetries;
  let lastError = 'Unknown provider failure';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await provider.send(input);
      return {
        status: 'SENT',
        providerName: provider.providerName,
        providerMessageId: res.messageId,
        attempts: attempt,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Provider request failed';
      if (attempt < maxAttempts) {
        await sleep(env.notifications.retryBaseDelayMs * Math.pow(2, attempt - 1));
      }
    }
  }

  return {
    status: 'FAILED',
    providerName: provider.providerName,
    errorMessage: lastError,
    attempts: maxAttempts,
  };
}

function mapCategory(eventType: LifecycleNotificationEvent): 'parcel_update' | 'slot_reminder' | 'otp_alert' {
  if (eventType === 'slot.booked' || eventType === 'slot.rescheduled') return 'slot_reminder';
  if (eventType === 'parcel.out_for_delivery') return 'otp_alert';
  return 'parcel_update';
}

export class NotificationService {
  constructor(
    private readonly providers: Record<
      Exclude<NotificationChannel, 'in_app'>,
      NotificationProvider
    > = defaultNotificationProviders
  ) {}

  async dispatchLifecycleNotification(input: NotificationPayload): Promise<NotificationDelivery[]> {
    const safeTitle = redactOtpLikeTokens(input.title);
    const safeMessage = redactOtpLikeTokens(input.message);
    const channels: NotificationChannel[] = input.channels ?? ['in_app', 'email', 'sms', 'whatsapp', 'push'];
    const results: NotificationDelivery[] = [];

    let recipientEmail = input.recipientEmail;
    let recipientPhone = input.recipientPhone;
    if (recipientEmail === undefined || recipientPhone === undefined) {
      const profile = await repo.findProfileById(input.recipientId).catch(() => undefined);
      recipientEmail = recipientEmail ?? profile?.email ?? null;
      recipientPhone = recipientPhone ?? profile?.phone ?? null;
    }

    let inAppNotificationId: string | null = null;

    if (channels.includes('in_app')) {
      try {
        const existingInApp = await repo.findNotificationDelivery(input.recipientId, 'in_app', input.dedupeKey);
        if (existingInApp && existingInApp.status === 'SENT') {
          results.push(existingInApp);
        } else {
          const notif = await repo.addNotification({
            recipient_id: input.recipientId,
            parcel_id: input.parcelId ?? null,
            title: safeTitle,
            message: safeMessage,
            category: mapCategory(input.eventType),
          });
          inAppNotificationId = notif.id;
          const delivery = await repo.upsertNotificationDelivery({
            notification_id: notif.id,
            recipient_id: input.recipientId,
            parcel_id: input.parcelId ?? null,
            event_type: input.eventType,
            dedupe_key: input.dedupeKey,
            channel: 'in_app',
            status: 'SENT',
            attempts: 1,
            provider_name: 'parcelbridge-in-app',
            provider_message_id: notif.id,
            error_message: null,
          });
          results.push(delivery);
        }
      } catch (err) {
        logger.error('In-app notification persistence failed', {
          recipientId: input.recipientId,
          eventType: input.eventType,
          error: err instanceof Error ? err.message : 'unknown',
        });
      }
    }

    for (const ch of channels) {
      if (ch === 'in_app') continue;
      try {
        const existing = await repo.findNotificationDelivery(input.recipientId, ch, input.dedupeKey);
        if (existing && existing.status === 'SENT') {
          results.push(existing);
          continue;
        }

        const provider = this.providers[ch];
        const to = ch === 'email' ? recipientEmail : ch === 'push' ? input.recipientId : recipientPhone;
        const sendRes = await executeWithRetry(provider, {
          to,
          title: safeTitle,
          message: safeMessage,
          eventType: input.eventType,
        });

        const delivery = await repo.upsertNotificationDelivery({
          notification_id: inAppNotificationId,
          recipient_id: input.recipientId,
          parcel_id: input.parcelId ?? null,
          event_type: input.eventType,
          dedupe_key: input.dedupeKey,
          channel: ch,
          status: sendRes.status,
          attempts: (existing?.attempts ?? 0) + sendRes.attempts,
          provider_name: sendRes.providerName,
          provider_message_id: sendRes.providerMessageId ?? null,
          error_message: sendRes.errorMessage ?? null,
        });
        results.push(delivery);
      } catch (err) {
        logger.error('External notification dispatch failed', {
          channel: ch,
          recipientId: input.recipientId,
          eventType: input.eventType,
          error: err instanceof Error ? err.message : 'unknown',
        });
      }
    }

    return results;
  }

  async retryDelivery(deliveryId: string, actor: AuthTokenPayload): Promise<NotificationDelivery> {
    const existing = await repo.findNotificationDeliveryById(deliveryId);
    if (!existing) {
      throw new AppError(404, 'Notification delivery record not found', 'NOT_FOUND');
    }

    if ((actor.role === 'society_admin' || actor.role === 'hub_manager') && existing.parcel_id) {
      const parcel = await repo.findParcelById(existing.parcel_id);
      if (!parcel || (actor.societyId && parcel.society_id !== actor.societyId)) {
        throw new AppError(403, 'Cannot retry notifications outside your assigned society', 'FORBIDDEN');
      }
    }

    if (existing.channel === 'in_app' || existing.status === 'SENT') {
      return existing;
    }

    const profile = await repo.findProfileById(existing.recipient_id);
    const provider = this.providers[existing.channel];
    const to =
      existing.channel === 'email'
        ? profile?.email
        : existing.channel === 'push'
          ? existing.recipient_id
          : profile?.phone;

    const sendRes = await executeWithRetry(provider, {
      to,
      title: `PARCELBRIDGE Update (${existing.event_type})`,
      message: `Notification retry for event ${existing.event_type}.`,
      eventType: existing.event_type,
    });

    return repo.upsertNotificationDelivery({
      notification_id: existing.notification_id,
      recipient_id: existing.recipient_id,
      parcel_id: existing.parcel_id,
      event_type: existing.event_type,
      dedupe_key: existing.dedupe_key,
      channel: existing.channel,
      status: sendRes.status,
      attempts: existing.attempts + sendRes.attempts,
      provider_name: sendRes.providerName,
      provider_message_id: sendRes.providerMessageId ?? null,
      error_message: sendRes.errorMessage ?? null,
    });
  }
}

export const notificationService = new NotificationService();
