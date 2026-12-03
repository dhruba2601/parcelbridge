import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { AuthenticatedWebhookRequest, verifyPartnerWebhook } from '../middleware/webhookAuth';
import { processPartnerWebhookEvent } from '../services/integrationService';

export const webhooksRouter = Router();

const webhookEventSchema = z.object({
  partnerCode: z.string().min(2).max(40),
  eventId: z.string().min(4).max(120).optional(),
  externalTrackingId: z.string().min(3).max(80),
  eventType: z.enum(['parcel.dispatched', 'parcel.arrived_at_gate', 'parcel.cancelled']),
  occurredAt: z.string(),
  platform: z.string().min(2).max(40).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

webhooksRouter.post(
  '/courier-event',
  verifyPartnerWebhook,
  validateBody(webhookEventSchema),
  async (req: AuthenticatedWebhookRequest, res, next) => {
    try {
      const partner = req.courierPartner;
      if (!partner) {
        throw new AppError(401, 'Partner authentication required', 'WEBHOOK_AUTH_MISSING');
      }

      const idempotencyKey =
        req.header('X-Idempotency-Key')?.trim() ||
        req.body.eventId?.trim() ||
        `${req.body.partnerCode}:${req.body.eventType}:${req.body.externalTrackingId}:${req.header('X-ParcelBridge-Timestamp')}`;

      const result = await processPartnerWebhookEvent({
        partner,
        idempotencyKey,
        payload: req.body,
      });

      res.status(result.statusCode).json(result);
    } catch (err) {
      next(err);
    }
  }
);
