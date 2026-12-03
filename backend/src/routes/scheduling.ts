import { Router } from 'express';
import { env } from '../config/env';
import { repo } from '../db/repository';
import { authenticate, requireRoles } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { enforceCancelRules, enforceRescheduleRules } from '../services/bookingRules';
import { notificationService } from '../services/notificationService';
import { createBookingSchema, createSlotSchema, rescheduleSchema } from '../validators/schemas';

export const schedulingRouter = Router();

schedulingRouter.get('/booking-rules', (_req, res) => {
  res.json({ rules: env.bookingRules });
});

schedulingRouter.get('/delivery-slots', async (req, res, next) => {
  try {
    const societyId = typeof req.query.societyId === 'string' ? req.query.societyId : undefined;
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const slots = await repo.listSlots({ societyId, date });
    res.json({ slots });
  } catch (err) {
    next(err);
  }
});

schedulingRouter.post(
  '/delivery-slots',
  authenticate,
  requireRoles('super_admin', 'hub_manager', 'society_admin'),
  validateBody(createSlotSchema),
  async (req, res, next) => {
    try {
      const user = req.user!;
      if ((user.role === 'society_admin' || user.role === 'hub_manager') && user.societyId && req.body.societyId !== user.societyId) {
        throw new AppError(403, 'Cannot create delivery slots outside your assigned society', 'FORBIDDEN');
      }

      if (req.body.endTime <= req.body.startTime) {
        throw new AppError(400, 'Slot end time must be after start time', 'INVALID_SLOT_TIME_RANGE');
      }

      try {
        Intl.DateTimeFormat(undefined, { timeZone: req.body.timezone });
      } catch {
        throw new AppError(400, 'Invalid IANA timezone identifier', 'INVALID_TIMEZONE');
      }

      const slot = await repo.createSlot({
        hub_id: req.body.hubId,
        society_id: req.body.societyId,
        slot_date: req.body.slotDate,
        start_time: req.body.startTime,
        end_time: req.body.endTime,
        timezone: req.body.timezone,
        max_capacity: req.body.maxCapacity,
        staff_available: req.body.staffAvailable,
        is_active: true,
        is_demo: false,
      });
      res.status(201).json({ slot });
    } catch (err) {
      next(err);
    }
  }
);

schedulingRouter.get('/delivery-bookings', authenticate, async (req, res, next) => {
  try {
    const user = req.user!;
    if (user.role === 'super_admin') {
      const bookings = await repo.listBookings();
      res.json({ bookings });
      return;
    }
    if ((user.role === 'society_admin' || user.role === 'hub_manager') && user.societyId) {
      const all = await repo.listBookings();
      const socParcels = await repo.listParcels({ societyId: user.societyId });
      const parcelIds = new Set(socParcels.map((p) => p.id));
      res.json({ bookings: all.filter((b) => parcelIds.has(b.parcel_id)) });
      return;
    }
    const bookings = await repo.listBookings(user.sub);
    res.json({ bookings });
  } catch (err) {
    next(err);
  }
});

schedulingRouter.post(
  '/delivery-bookings',
  authenticate,
  requireRoles('customer', 'super_admin', 'society_admin', 'hub_manager'),
  validateBody(createBookingSchema),
  async (req, res, next) => {
    try {
      const user = req.user!;
      let targetCustomerId = user.sub;

      if (user.role !== 'customer') {
        const parcel = await repo.findParcelById(req.body.parcelId);
        if (!parcel) {
          throw new AppError(404, 'Parcel not found', 'NOT_FOUND');
        }
        if ((user.role === 'society_admin' || user.role === 'hub_manager') && user.societyId && parcel.society_id !== user.societyId) {
          throw new AppError(403, 'Cannot schedule parcels outside your assigned society', 'FORBIDDEN');
        }
        targetCustomerId = parcel.customer_id;
      }

      const result = await repo.reserveSlotAtomic({
        parcelId: req.body.parcelId,
        customerId: targetCustomerId,
        slotId: req.body.slotId,
        instructions: req.body.deliveryInstructions,
        actorId: user.sub,
        actorRole: user.role,
      });

      await notificationService.dispatchLifecycleNotification({
        recipientId: targetCustomerId,
        parcelId: req.body.parcelId,
        eventType: 'slot.booked',
        dedupeKey: `slot.booked:${result.booking_id}`,
        title: 'Delivery Slot Confirmed',
        message: 'Your two-hour delivery slot has been confirmed.',
      });

      res.status(201).json({ booking: result });
    } catch (err) {
      next(err);
    }
  }
);

schedulingRouter.patch(
  '/delivery-bookings/:id',
  authenticate,
  requireRoles('customer', 'super_admin', 'society_admin', 'hub_manager'),
  validateBody(rescheduleSchema),
  async (req, res, next) => {
    try {
      const user = req.user!;
      const bookings = await repo.listBookings(user.role === 'customer' ? user.sub : undefined);
      const target = bookings.find((b) => b.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Booking not found', code: 'NOT_FOUND' });
        return;
      }

      if ((user.role === 'society_admin' || user.role === 'hub_manager') && user.societyId) {
        const parcel = await repo.findParcelById(target.parcel_id);
        if (!parcel || parcel.society_id !== user.societyId) {
          throw new AppError(403, 'Cannot reschedule bookings outside your assigned society', 'FORBIDDEN');
        }
      }

      const slots = await repo.listSlots();
      const currentSlot = slots.find((s) => s.id === target.slot_id);
      enforceRescheduleRules(target, currentSlot);

      const result = await repo.reserveSlotAtomic({
        parcelId: target.parcel_id,
        customerId: target.customer_id,
        slotId: req.body.slotId,
        instructions: req.body.deliveryInstructions,
        actorId: user.sub,
        actorRole: user.role,
      });

      await notificationService.dispatchLifecycleNotification({
        recipientId: target.customer_id,
        parcelId: target.parcel_id,
        eventType: 'slot.rescheduled',
        dedupeKey: `slot.rescheduled:${result.booking_id}`,
        title: 'Delivery Slot Rescheduled',
        message: 'Your delivery slot has been updated.',
      });

      res.json({ booking: result });
    } catch (err) {
      next(err);
    }
  }
);

schedulingRouter.delete(
  '/delivery-bookings/:id',
  authenticate,
  requireRoles('customer', 'super_admin', 'society_admin', 'hub_manager'),
  async (req, res, next) => {
    try {
      const user = req.user!;
      const isSocietyStaff = user.role === 'society_admin' || user.role === 'hub_manager';

      const allBookings = await repo.listBookings(user.role === 'customer' ? user.sub : undefined);
      const target = allBookings.find((b) => b.id === String(req.params.id));

      if (isSocietyStaff && user.societyId && target) {
        const parcel = await repo.findParcelById(target.parcel_id);
        if (!parcel || parcel.society_id !== user.societyId) {
          throw new AppError(403, 'Cannot cancel bookings outside your assigned society', 'FORBIDDEN');
        }
      }

      if (target && target.status === 'confirmed') {
        const slots = await repo.listSlots();
        const currentSlot = slots.find((s) => s.id === target.slot_id);
        enforceCancelRules(currentSlot);
      }

      const booking = await repo.cancelBookingAtomic(String(req.params.id), user.sub);

      await notificationService.dispatchLifecycleNotification({
        recipientId: target?.customer_id ?? user.sub,
        parcelId: booking.parcel_id,
        eventType: 'parcel.cancelled_or_failed',
        dedupeKey: `slot.cancelled:${booking.id}`,
        title: 'Delivery Booking Cancelled',
        message: 'Your delivery slot booking has been cancelled and capacity released.',
      });

      res.json({ booking });
    } catch (err) {
      next(err);
    }
  }
);
