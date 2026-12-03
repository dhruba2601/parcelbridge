import { env } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { DeliveryBooking, DeliverySlot, Parcel } from '../types';

function getTimezoneOffsetMs(utcGuessMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcGuessMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hr = map.hour === '24' ? '00' : map.hour;
  const tzAsUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(hr),
    Number(map.minute),
    Number(map.second)
  );
  return tzAsUtc - utcGuessMs;
}

/**
 * Converts a delivery slot's local date + start/end times in its IANA timezone to UTC epoch ms.
 */
export function getSlotUtcWindowMs(slot: Pick<DeliverySlot, 'slot_date' | 'start_time' | 'end_time' | 'timezone'>): {
  startUtcMs: number;
  endUtcMs: number;
} {
  const [y, m, d] = slot.slot_date.split('-').map(Number);
  const [sh, sm, ss = 0] = slot.start_time.split(':').map(Number);
  const [eh, em, es = 0] = slot.end_time.split(':').map(Number);

  const startGuess = Date.UTC(y, m - 1, d, sh, sm, ss);
  const endGuess = Date.UTC(y, m - 1, d, eh, em, es);

  const startUtcMs = startGuess - getTimezoneOffsetMs(startGuess, slot.timezone || 'Asia/Kolkata');
  const endUtcMs = endGuess - getTimezoneOffsetMs(endGuess, slot.timezone || 'Asia/Kolkata');
  return { startUtcMs, endUtcMs };
}

/**
 * Enforces configurable rescheduling notice window and max-reschedule limit.
 */
export function enforceRescheduleRules(
  booking: DeliveryBooking,
  currentSlot: DeliverySlot | undefined
): void {
  const maxAttempts = env.bookingRules.maxRescheduleAttempts;
  if ((booking.reschedule_count ?? 0) >= maxAttempts) {
    throw new AppError(
      400,
      `Maximum reschedule limit (${maxAttempts}) reached for this booking`,
      'MAX_RESCHEDULES_EXCEEDED'
    );
  }

  if (currentSlot && env.bookingRules.minRescheduleNoticeMinutes > 0) {
    const { startUtcMs } = getSlotUtcWindowMs(currentSlot);
    const noticeMs = env.bookingRules.minRescheduleNoticeMinutes * 60_000;
    if (startUtcMs - Date.now() < noticeMs) {
      throw new AppError(
        400,
        `Rescheduling requires at least ${env.bookingRules.minRescheduleNoticeMinutes} minutes notice before slot start`,
        'RESCHEDULE_NOTICE_WINDOW_CLOSED'
      );
    }
  }
}

/**
 * Enforces configurable cancellation notice window.
 */
export function enforceCancelRules(currentSlot: DeliverySlot | undefined): void {
  if (currentSlot && env.bookingRules.minCancelNoticeMinutes > 0) {
    const { startUtcMs } = getSlotUtcWindowMs(currentSlot);
    const noticeMs = env.bookingRules.minCancelNoticeMinutes * 60_000;
    if (startUtcMs - Date.now() < noticeMs) {
      throw new AppError(
        400,
        `Cancellation requires at least ${env.bookingRules.minCancelNoticeMinutes} minutes notice before slot start`,
        'CANCELLATION_NOTICE_WINDOW_CLOSED'
      );
    }
  }
}

/**
 * Validates booking-to-assignment consistency before dispatching a parcel.
 */
export function enforceDispatchBookingRules(
  parcel: Parcel,
  activeBooking: DeliveryBooking | undefined,
  slot: DeliverySlot | undefined
): void {
  if (parcel.current_status === 'Delivery scheduled' && !activeBooking) {
    throw new AppError(
      400,
      'Parcel is marked Delivery scheduled but has no active confirmed booking',
      'MISSING_CONFIRMED_BOOKING'
    );
  }

  if (!activeBooking) return;

  if (!slot || !slot.is_active) {
    throw new AppError(400, 'Confirmed booking references an inactive or missing delivery slot', 'SLOT_NOT_AVAILABLE');
  }

  if (slot.society_id !== parcel.society_id || slot.hub_id !== parcel.hub_id) {
    throw new AppError(400, 'Confirmed booking slot does not match parcel hub/society', 'SLOT_HUB_SOCIETY_MISMATCH');
  }

  const { endUtcMs } = getSlotUtcWindowMs(slot);
  if (endUtcMs <= Date.now()) {
    throw new AppError(400, 'Confirmed booking slot window has already expired; reschedule before dispatch', 'BOOKING_SLOT_EXPIRED');
  }
}
