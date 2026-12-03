import crypto from 'node:crypto';
import {
  ACTIVE_BOOKING_CONDITION,
  VEHICLE_BOOKING_CONFLICT_MESSAGE,
  VEHICLE_OWNERSHIP_ERROR_MESSAGE,
  bookingInterval,
  normalizeVehiclePlate,
  vehicleLockKey
} from '../utils/vehicleBooking.js';

function conflictError() {
  const error = new Error(VEHICLE_BOOKING_CONFLICT_MESSAGE);
  error.status = 409;
  return error;
}

function ownershipError() {
  const error = new Error(VEHICLE_OWNERSHIP_ERROR_MESSAGE);
  error.status = 422;
  return error;
}

async function lockKey(connection, key) {
  await connection.execute('INSERT IGNORE INTO vehicle_slot_locks(vehicle_key) VALUES(?)', [key]);
  const [rows] = await connection.execute('SELECT vehicle_key FROM vehicle_slot_locks WHERE vehicle_key=? FOR UPDATE', [key]);
  if (!rows.length) throw new Error('Unable to lock the booking schedule');
  return key;
}

export async function lockVehicleSchedule(connection, plate) {
  return lockKey(connection, vehicleLockKey(plate));
}

/**
 * Transaction-scoped lock on any named resource, stored in vehicle_slot_locks
 * under a prefixed hash so it can never collide with a vehicle key.
 * Lock order used everywhere: coupon -> vehicle -> slot.
 */
export function lockNamedResource(connection, name) {
  return lockKey(connection, crypto.createHash('sha256').update(`named|${name}`).digest('hex'));
}

// Serializes capacity checks for one pincode/date/slot only, instead of the
// whole pincode, so 500 customers in one area do not queue behind each other.
export function lockSlotCapacity(connection, { pincode, booking_date: bookingDate, time_slot: timeSlot }) {
  const date = bookingDate instanceof Date ? bookingDate.toISOString().slice(0, 10) : String(bookingDate);
  return lockNamedResource(connection, `slot|${pincode}|${date}|${timeSlot}`);
}

export async function findVehicleBookingConflict(connection, input, { excludeBookingId = null, forUpdate = false } = {}) {
  const plate = normalizeVehiclePlate(input.registration_plate);
  const compactPlate = plate.replace(/ /g, '');
  const { start, end } = bookingInterval(input);
  const parameters = [compactPlate, end, start];
  const exclusions = excludeBookingId ? ' AND b.id<>?' : '';
  if (excludeBookingId) parameters.push(excludeBookingId);
  const [rows] = await connection.execute(
    `SELECT b.id, b.booking_code FROM bookings b
     WHERE b.plate_compact=?
       AND b.starts_at < ? AND b.ends_at > ?
       AND ${ACTIVE_BOOKING_CONDITION}${exclusions}
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    parameters
  );
  return rows[0] || null;
}

export async function assertVehicleSlotAvailable(connection, input, { excludeBookingId = null, expectedUserId = null } = {}) {
  const plate = normalizeVehiclePlate(input.registration_plate);
  const compactPlate = plate.replace(/ /g, '');
  const interval = bookingInterval(input);
  await lockVehicleSchedule(connection, plate);
  if (expectedUserId !== null) {
    // Only a paid booking links a plate to an account; an abandoned unpaid hold must not lock out the real owner.
    const [owners] = await connection.execute("SELECT user_id FROM bookings WHERE plate_compact=? AND payment_status='paid' ORDER BY created_at ASC LIMIT 1", [compactPlate]);
    if (owners.length && Number(owners[0].user_id) !== Number(expectedUserId)) throw ownershipError();
  }
  const conflict = await findVehicleBookingConflict(connection, { ...input, registration_plate: plate }, { excludeBookingId, forUpdate: true });
  if (conflict) throw conflictError();
  return { plate, ...interval };
}
