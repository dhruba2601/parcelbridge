import { Router } from 'express';
import { z } from 'zod';
import { listSupportedPlatforms } from '../integrations/adapters';
import { repo } from '../db/repository';
import { authenticate, requireRoles } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import {
  authenticatePartnerApiKey,
  createPartnerWithCredentials,
  processPartnerParcelIntake,
  revokePartner,
  rotatePartnerCredentials,
  toSafeCourierPartner,
} from '../services/integrationService';

export const integrationsRouter = Router();

const createPartnerSchema = z.object({
  name: z.string().min(2).max(120),
  code: z.string().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
  ownerProfileId: z.string().uuid().nullable().optional(),
  integrationStatus: z.enum(['planned', 'sandbox', 'active', 'paused']).optional(),
  webhookEndpoint: z.string().url().nullable().optional(),
  allowedPlatforms: z.array(z.string().min(2).max(40)).min(1).optional(),
  allowedEvents: z.array(z.string().min(3).max(60)).min(1).optional(),
  allowedSocietyIds: z.array(z.string().uuid()).nullable().optional(),
});

const intakeBodySchema = z.object({
  platform: z.string().min(2).max(40).default('generic'),
  payload: z.record(z.string(), z.unknown()),
});

integrationsRouter.get('/platforms', (_req, res) => {
  res.json({ platforms: listSupportedPlatforms() });
});

integrationsRouter.post(
  '/partners',
  authenticate,
  requireRoles('super_admin'),
  validateBody(createPartnerSchema),
  async (req, res, next) => {
    try {
      const result = await createPartnerWithCredentials(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.get(
  '/partners',
  authenticate,
  requireRoles('super_admin', 'business_partner'),
  async (req, res, next) => {
    try {
      const list = await repo.listCourierPartners(
        req.user!.role === 'business_partner' ? req.user!.sub : undefined
      );
      res.json({ partners: list.map(toSafeCourierPartner) });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  '/partners/:id/rotate',
  authenticate,
  requireRoles('super_admin'),
  async (req, res, next) => {
    try {
      const result = await rotatePartnerCredentials(String(req.params.id));
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  '/partners/:id/revoke',
  authenticate,
  requireRoles('super_admin'),
  async (req, res, next) => {
    try {
      const partner = await revokePartner(String(req.params.id));
      res.json({ partner });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.get(
  '/events',
  authenticate,
  requireRoles('super_admin', 'business_partner'),
  async (req, res, next) => {
    try {
      if (req.user!.role === 'business_partner') {
        const ownPartners = await repo.listCourierPartners(req.user!.sub);
        const events = await repo.listIntegrationEvents(ownPartners.map((p) => p.id));
        res.json({ events });
        return;
      }
      const events = await repo.listIntegrationEvents();
      res.json({ events });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  '/parcels/intake',
  validateBody(intakeBodySchema),
  async (req, res, next) => {
    try {
      const partnerCode = req.header('X-Partner-Code');
      const apiKey = req.header('X-Partner-Api-Key');
      const idempotencyKey = req.header('Idempotency-Key');

      if (!partnerCode || !apiKey) {
        throw new AppError(401, 'Missing X-Partner-Code or X-Partner-Api-Key header', 'PARTNER_AUTH_MISSING');
      }
      if (!idempotencyKey || idempotencyKey.trim().length < 8) {
        throw new AppError(400, 'Valid Idempotency-Key header (min 8 chars) is required', 'IDEMPOTENCY_KEY_REQUIRED');
      }

      const partner = await authenticatePartnerApiKey(partnerCode, apiKey);
      const result = await processPartnerParcelIntake({
        partner,
        idempotencyKey: idempotencyKey.trim(),
        platform: req.body.platform,
        payload: req.body.payload,
      });

      res.status(result.statusCode).json(result);
    } catch (err) {
      next(err);
    }
  }
);
