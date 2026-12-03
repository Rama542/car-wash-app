import crypto from 'node:crypto';
import { formatPlate } from './carDetails.js';

export const VEHICLE_BOOKING_CONFLICT_MESSAGE = 'This vehicle already has a booking scheduled during this time slot. Please select another vehicle or choose a different time slot.';
export const VEHICLE_OWNERSHIP_ERROR_MESSAGE = 'This vehicle is already linked to another customer account.';

// The mobile app currently schedules 30-minute arrival windows and does not
// store a wash duration. These intervals therefore represent arrival windows.
export const BOOKING_SLOT_MINUTES = 30;
export const ACTIVE_BOOKING_CONDITION = "b.job_status NOT IN ('cancelled','completed') AND b.payment_status <> 'refunded' AND (b.booking_state = 'confirmed' OR (b.booking_state = 'reserved' AND b.payment_hold_until > UTC_TIMESTAMP()))";

export function normalizeVehiclePlate(value) {
  const plate = formatPlate(value);
  if (!plate) throw Object.assign(new Error('Enter a valid registration plate.'), { status: 422 });
  return plate;
}

export function vehicleLockKey(value) {
  return crypto.createHash('sha256').update(normalizeVehiclePlate(value)).digest('hex');
}

export function bookingInterval(input) {
  const date = input.booking_date instanceof Date ? input.booking_date.toISOString().slice(0, 10) : String(input.booking_date || '');
  const time = String(input.time_slot || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw Object.assign(new Error('Select a valid booking date and time.'), { status: 422 });
  }
  const start = new Date(`${date}T${time}:00.000Z`);
  if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error('Select a valid booking date.'), { status: 422 });
  }
  return { start, end: new Date(start.getTime() + BOOKING_SLOT_MINUTES * 60_000) };
}

// Slot times are India wall-clock times stored without an offset (see bookingInterval).
const IST_OFFSET_MS = 330 * 60_000;
export const MAX_ADVANCE_BOOKING_DAYS = 30;

// Capacity is counted per exact time_slot, so off-grid times (09:07) would
// each get a fresh washer pool. Only 30-minute grid slots are bookable.
export const SLOT_TIME_PATTERN = /^([01]\d|2[0-3]):(00|30)$/;

export function slotTimingError(input, now = Date.now()) {
  const { start } = bookingInterval(input);
  if (!SLOT_TIME_PATTERN.test(String(input.time_slot))) return 'Choose a slot that starts on the hour or half hour.';
  const indiaNow = now + IST_OFFSET_MS;
  if (start.getTime() <= indiaNow) return 'This time slot has already started. Please choose a later time.';
  if (start.getTime() > indiaNow + MAX_ADVANCE_BOOKING_DAYS * 86_400_000) return `Bookings can be made up to ${MAX_ADVANCE_BOOKING_DAYS} days ahead.`;
  return null;
}

export function intervalsOverlap(existingStart, existingEnd, requestedStart, requestedEnd) {
  return new Date(existingStart).getTime() < new Date(requestedEnd).getTime() &&
    new Date(existingEnd).getTime() > new Date(requestedStart).getTime();
}
