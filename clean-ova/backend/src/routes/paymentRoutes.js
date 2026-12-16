import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { formatPlate, validCarModel } from '../utils/carDetails.js';
import { SLOT_TIME_PATTERN } from '../utils/vehicleBooking.js';
import {
  createPayment,
  getPayment,
  markPaymentLaunched,
  paymentHistory,
  paymentQr,
  paymentReceipt,
  validateCoupon,
  verifyPayment
} from '../controllers/paymentController.js';

const router = Router();
const maxRequests = Number(process.env.PAYMENT_RATE_LIMIT_MAX) || 120;
// Keyed by the signed-in customer, not the IP: Indian mobile carriers put many
// customers behind one CGNAT address, and an attacker can rotate IPs anyway.
const customerKey = req => (req.user?.id ? `customer:${req.user.id}` : `ip:${req.ip}`);
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: maxRequests,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: customerKey,
  message: { error: 'Too many payment requests. Please wait and try again.' }
});
// Coupon guessing: only rejected coupon attempts count, so normal bill previews are unaffected.
const couponGuessLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.COUPON_ATTEMPT_LIMIT_MAX) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: customerKey,
  skip: req => !req.body?.coupon_code,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode < 400 || res.statusCode === 409,
  message: { error: 'Too many coupon attempts. Please try again later.' }
});
const car = z.enum(['hatchback', 'sedan', 'suv']);
const service = z.enum(['normal', 'deep']);
const bookingInput = z.object({
  car_type: car,
  car_model: z.string().trim().min(2).max(120),
  registration_plate: z.string().trim().max(32),
  service_type: service,
  pincode: z.string().regex(/^\d{6}$/),
  address: z.string().min(8).max(1000),
  // Number the washer calls on arrival (customers sign in with Google, so it is not known from sign-in).
  contact_phone: z.string().trim().regex(/^(\+91)?[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number.').optional(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  booking_date: z.string().date(),
  time_slot: z.string().regex(SLOT_TIME_PATTERN, 'Choose a slot that starts on the hour or half hour.'),
  coupon_code: z.string().trim().min(2).max(64).optional()
}).superRefine((value, context) => {
  if (!validCarModel(value.car_type, value.car_model)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['car_model'], message: 'Select a valid car model for this vehicle type.' });
  }
  if (!formatPlate(value.registration_plate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['registration_plate'], message: 'Enter a valid registration plate such as KA 03 MN 4521.' });
  }
});

router.post('/payments/create', requireAuth('customer'), paymentLimiter, couponGuessLimiter, validate(bookingInput), createPayment);
router.get('/payments/history', requireAuth('customer'), paymentHistory);
router.post('/coupons/validate', requireAuth('customer'), paymentLimiter, couponGuessLimiter, validate(bookingInput), validateCoupon);
router.get('/payments/:id/qr', requireAuth('customer'), paymentQr);
router.get('/payments/:id/receipt', requireAuth('customer'), paymentReceipt);
router.post('/payments/:id/launch', requireAuth('customer'), paymentLimiter, validate(z.object({ app_hint: z.string().max(64).optional() })), markPaymentLaunched);
router.post('/payments/:id/verify', requireAuth('customer'), paymentLimiter, verifyPayment);
router.get('/payments/:id', requireAuth('customer'), getPayment);

export default router;
