import crypto from 'crypto';
import { db } from '../config/db.js';
import { razorpay } from '../config/razorpay.js';
import { code, otp, paymentSignature } from '../utils/booking.js';
import { CAR_MODELS, OTHER_MODEL } from '../utils/carDetails.js';
import { bookingInterval, VEHICLE_BOOKING_CONFLICT_MESSAGE } from '../utils/vehicleBooking.js';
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
    connection = await db.getConnection();
    const conflict = await findVehicleBookingConflict(connection, {
      registration_plate: req.body.registration_plate,
      booking_date: req.body.date,
      time_slot: req.body.time_slot
    });
    if (conflict) return res.json({ available: false, remaining: 0, error: VEHICLE_BOOKING_CONFLICT_MESSAGE });
    const [[staff]] = await connection.execute('SELECT COUNT(*) total FROM staff WHERE status="active"');
    const [[booked]] = await connection.execute("SELECT COUNT(*) total FROM bookings WHERE booking_date=? AND time_slot=? AND pincode=? AND job_status IN ('assigned','in_progress')", [req.body.date, req.body.time_slot, req.body.pincode]);
    res.json({ available: Number(staff.total) > Number(booked.total), remaining: Math.max(0, Number(staff.total) - Number(booked.total)) });
  } catch (error) { next(error); }
  finally { connection?.release(); }
}

export async function createOrder(req, res, next) {
  let connection;
  try {
    if (process.env.ENABLE_RAZORPAY_FALLBACK !== 'true') return res.status(410).json({ error: 'Razorpay fallback is disabled. Use the Direct UPI payment flow.' });
    const input = req.body;
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[area]] = await connection.execute('SELECT id FROM service_areas WHERE pincode=? AND is_active=1', [input.pincode]);
    if (!area) {
      await connection.rollback();
      return res.status(422).json({ error: 'Service unavailable for this pincode' });
    }
    const [[rate]] = await connection.execute('SELECT price FROM pricing WHERE car_type=? AND service_type=?', [input.car_type, input.service_type]);
    if (!rate) {
      await connection.rollback();
      return res.status(422).json({ error: 'Pricing unavailable' });
    }
    const vehicle = await assertVehicleSlotAvailable(connection, input, { expectedUserId: req.user.id });
    const interval = bookingInterval(input);
    const amount = Math.round(Number(rate.price) * 100);
    const order = await razorpay.orders.create({ amount, currency: 'INR', receipt: code() });
    const bookingCode = code();
    await connection.execute(
      'INSERT INTO bookings(booking_code,user_id,car_type,car_model,registration_plate,service_type,pincode,address,customer_lat,customer_lng,booking_date,time_slot,starts_at,ends_at,total_amount,start_otp,razorpay_order_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [bookingCode, req.user.id, input.car_type, input.car_model, vehicle.plate, input.service_type, input.pincode, input.address, input.latitude ?? null, input.longitude ?? null, input.booking_date, input.time_slot, interval.start, interval.end, rate.price, otp(), order.id]
    );
    await connection.commit();
    res.status(201).json({ razorpay_order_id: order.id, amount, currency: 'INR', key_id: process.env.RAZORPAY_KEY_ID });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally { connection?.release(); }
}

export async function verifyPayment(req, res, next) {
  let connection;
  try {
    if (process.env.ENABLE_RAZORPAY_FALLBACK !== 'true') return res.status(410).json({ error: 'Razorpay fallback is disabled. Use the Direct UPI payment flow.' });
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    const expected = Buffer.from(paymentSignature(razorpay_order_id, razorpay_payment_id));
    const actual = Buffer.from(razorpay_signature || '');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return res.status(400).json({ error: 'Payment signature invalid' });
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[booking]] = await connection.execute('SELECT id,booking_code,start_otp,registration_plate,booking_date,time_slot FROM bookings WHERE razorpay_order_id=?', [razorpay_order_id]);
    if (!booking) {
      await connection.rollback();
      return res.status(404).json({ error: 'Pending booking not found' });
    }
    try {
      await assertVehicleSlotAvailable(connection, booking, { excludeBookingId: booking.id, expectedUserId: req.user.id });
    } catch (error) {
      if (error.status === 409) {
        await connection.rollback();
        return res.status(409).json({ error: VEHICLE_BOOKING_CONFLICT_MESSAGE });
      }
      throw error;
    }
    const [result] = await connection.execute('UPDATE bookings SET payment_status="paid",razorpay_payment_id=? WHERE razorpay_order_id=? AND user_id=? AND payment_status="pending"', [razorpay_payment_id, razorpay_order_id, req.user.id]);
    if (!result.affectedRows) {
      await connection.rollback();
      return res.status(404).json({ error: 'Pending booking not found' });
    }
    await connection.commit();
    res.json({ success: true, booking_code: booking.booking_code, in_app_otp: booking.start_otp });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally { connection?.release(); }
}
