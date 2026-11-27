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

export async function lockVehicleSchedule(connection, plate) {
  const vehicleKey = vehicleLockKey(plate);
  await connection.execute('INSERT IGNORE INTO vehicle_slot_locks(vehicle_key) VALUES(?)', [vehicleKey]);
  const [rows] = await connection.execute('SELECT vehicle_key FROM vehicle_slot_locks WHERE vehicle_key=? FOR UPDATE', [vehicleKey]);
  if (!rows.length) throw new Error('Unable to lock the vehicle schedule');
  return vehicleKey;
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
     WHERE UPPER(REPLACE(REPLACE(b.registration_plate, ' ', ''), '-', ''))=?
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
    const [owners] = await connection.execute("SELECT user_id FROM bookings WHERE UPPER(REPLACE(REPLACE(registration_plate, ' ', ''), '-', ''))=? ORDER BY created_at ASC LIMIT 1", [compactPlate]);
    if (owners.length && Number(owners[0].user_id) !== Number(expectedUserId)) throw ownershipError();
  }
  const conflict = await findVehicleBookingConflict(connection, { ...input, registration_plate: plate }, { excludeBookingId, forUpdate: true });
  if (conflict) throw conflictError();
  return { plate, ...interval };
}
