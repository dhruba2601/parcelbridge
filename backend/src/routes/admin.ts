import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { repo } from '../db/repository';
import { authenticate, requireRoles } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { getAdminDashboardMetrics } from '../services/adminService';
import { notificationService } from '../services/notificationService';

export const adminRouter = Router();

const createSocietySchema = z.object({
  name: z.string().min(2).max(150),
  code: z
    .string()
    .trim()
    .min(2)
    .max(30)
    .regex(/^[A-Za-z0-9-]+$/, 'Society code may only contain letters, numbers, and hyphens')
    .transform((v) => v.toUpperCase()),
  addressLine1: z.string().min(3).max(200),
  city: z.string().min(2).max(80),
  state: z.string().min(2).max(80),
  postalCode: z.string().min(4).max(20),
  timezone: z.string().default('Asia/Kolkata'),
  totalUnits: z.number().int().min(1).default(100),
});

const createHubSchema = z.object({
  societyId: z.string().uuid().nullable().optional(),
  name: z.string().min(2).max(150),
  code: z.string().min(2).max(30),
  locationDescription: z.string().max(250).optional(),
  capacity: z.number().int().min(10).default(500),
  operatingHours: z.string().default('07:00 - 22:00'),
});

// Publicly readable societies list (id and name only; join codes are never exposed publicly)
adminRouter.get('/societies/public', async (_req, res, next) => {
  try {
    const societies = await repo.listSocieties();
    res.json({
      societies: societies.map((s) => ({ id: s.id, name: s.name })),
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get(
  '/dashboard',
  authenticate,
  requireRoles('super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const data = await getAdminDashboardMetrics(req.user!);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.get(
  '/analytics',
  authenticate,
  requireRoles('super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const data = await getAdminDashboardMetrics(req.user!);
      res.json({ analytics: data.metrics });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.get(
  '/residents',
  authenticate,
  requireRoles('super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const users = await repo.listProfiles();
      const societyScope =
        (req.user!.role === 'society_admin' || req.user!.role === 'hub_manager') && req.user!.societyId
          ? req.user!.societyId
          : typeof req.query.societyId === 'string'
            ? req.query.societyId
            : undefined;
      const residents = users
        .filter((u) => u.role_code === 'customer' && u.is_active && (!societyScope || u.society_id === societyScope))
        .map((u) => ({
          id: u.id,
          full_name: u.full_name,
          flat_number: u.flat_number,
          society_id: u.society_id,
          unit_id: u.unit_id,
        }));
      res.json({ residents });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.get(
  '/users',
  authenticate,
  requireRoles('super_admin', 'society_admin'),
  async (req, res, next) => {
    try {
      const users = await repo.listProfiles();
      const scoped =
        req.user!.role === 'society_admin' && req.user!.societyId
          ? users.filter((u) => u.society_id === req.user!.societyId)
          : users;
      res.json({ users: scoped });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.get(
  '/audit-logs',
  authenticate,
  requireRoles('super_admin'),
  async (_req, res, next) => {
    try {
      if (env.storageDriver === 'supabase') {
        const { data } = await getSupabaseAdmin().from('audit_logs').select('*').order('created_at', { ascending: false }).limit(100);
        res.json({ logs: data ?? [] });
        return;
      }
      res.json({ logs: repo.memory.auditLogs.slice(0, 100) });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/societies',
  authenticate,
  requireRoles('super_admin'),
  validateBody(createSocietySchema),
  async (req, res, next) => {
    try {
      const society = await repo.createSociety({
        name: req.body.name,
        code: req.body.code,
        address_line1: req.body.addressLine1,
        city: req.body.city,
        state: req.body.state,
        postal_code: req.body.postalCode,
        timezone: req.body.timezone,
        total_units: req.body.totalUnits,
        is_active: true,
        is_demo: false,
      });
      res.status(201).json({ society });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/hubs',
  authenticate,
  requireRoles('super_admin', 'hub_manager'),
  validateBody(createHubSchema),
  async (req, res, next) => {
    try {
      let targetSocietyId: string | null = req.body.societyId ?? null;
      if (req.user!.role === 'hub_manager') {
        if (!req.user!.societyId) {
          throw new AppError(403, 'Hub manager must be assigned to a society', 'FORBIDDEN');
        }
        if (targetSocietyId && targetSocietyId !== req.user!.societyId) {
          throw new AppError(403, 'Cannot create hubs outside your assigned society', 'FORBIDDEN');
        }
        targetSocietyId = req.user!.societyId;
      }

      const hub = await repo.createHub({
        society_id: targetSocietyId,
        name: req.body.name,
        code: req.body.code,
        location_description: req.body.locationDescription ?? null,
        capacity: req.body.capacity,
        current_occupancy: 0,
        operating_hours: req.body.operatingHours,
        is_active: true,
        is_demo: false,
      });
      res.status(201).json({ hub });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.get(
  '/notification-deliveries',
  authenticate,
  requireRoles('super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const societyScope =
        (req.user!.role === 'society_admin' || req.user!.role === 'hub_manager') && req.user!.societyId
          ? req.user!.societyId
          : undefined;
      const deliveries = await repo.listNotificationDeliveries({ societyId: societyScope });
      res.json({ deliveries });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/notification-deliveries/:id/retry',
  authenticate,
  requireRoles('super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const delivery = await notificationService.retryDelivery(String(req.params.id), req.user!);
      res.json({ delivery });
    } catch (err) {
      next(err);
    }
  }
);
