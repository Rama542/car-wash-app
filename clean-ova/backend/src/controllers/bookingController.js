import crypto from 'crypto';
import { beginReadCommitted, db } from '../config/db.js';
import { razorpay } from '../config/razorpay.js';
import { code, otp, paymentSignature } from '../utils/booking.js';
import { CAR_MODELS, OTHER_MODEL } from '../utils/carDetails.js';
import { bookingInterval, slotTimingError, VEHICLE_BOOKING_CONFLICT_MESSAGE } from '../utils/vehicleBooking.js';
import { assertVehicleSlotAvailable, findVehicleBookingConflict } from '../services/vehicleBookingGuard.js';

export async function carModels(req, res, next) {
  try { res.json({ models: CAR_MODELS, other: OTHER_MODEL }); }
  catch (error) { next(error); }
}

export async function checkPincode(req, res, next) {
  try {
    const [[area]] = await db.execute('SELECT area_name FROM service_areas WHERE pincode=? AND is_active=1', [req.body.pincode]);
    res.json(area ? { available: true, area_name: area.area_name } : { available: false });
  } catch (error) { next(error); }
}

export async function pricing(req, res, next) {
  try {
    const [rows] = await db.execute('SELECT car_type,service_type,price FROM pricing WHERE (? IS NULL OR car_type=?)', [req.query.car_type || null, req.query.car_type || null]);
    res.json(rows);
  } catch (error) { next(error); }
}

export async function availability(req, res, next) {
  let connection;
  try {
    const slot = { registration_plate: req.body.registration_plate, booking_date: req.body.date, time_slot: req.body.time_slot };
    const timingError = slotTimingError(slot);
    if (timingError) return res.json({ available: false, remaining: 0, error: timingError });
    connection = await db.getConnection();
    const conflict = await findVehicleBookingConflict(connection, slot);
    if (conflict) return res.json({ available: false, remaining: 0, error: VEHICLE_BOOKING_CONFLICT_MESSAGE });
    const [[staff]] = await connection.execute(`SELECT COUNT(*) total FROM staff WHERE status='active'`);
    // Same rule as payment creation: unpaid holds count only until they expire.
    const [[booked]] = await connection.execute(
      `SELECT COUNT(*) total FROM bookings WHERE booking_date=? AND time_slot=? AND pincode=? AND job_status<>'cancelled'
         AND (booking_state='confirmed' OR (booking_state='reserved' AND payment_hold_until>UTC_TIMESTAMP()))`,
      [req.body.date, req.body.time_slot, req.body.pincode]
    );
    if (Number(staff.total) <= Number(booked.total)) return res.json({ available: false, remaining: 0, error: 'All washers are booked for this slot. Please choose another time.' });
    res.json({ available: Number(staff.total) > Number(booked.total), remaining: Math.max(0, Number(staff.total) - Number(booked.total)) });
  } catch (error) { next(error); }
  finally { connection?.release(); }
}
