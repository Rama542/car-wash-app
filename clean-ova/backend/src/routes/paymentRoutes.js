import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { formatPlate, validCarModel } from '../utils/carDetails.js';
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
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: maxRequests,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many payment requests. Please wait and try again.' }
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
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  booking_date: z.string().date(),
  time_slot: z.string().regex(/^\d{2}:\d{2}$/),
  coupon_code: z.string().trim().min(2).max(64).optional()
}).superRefine((value, context) => {
  if (!validCarModel(value.car_type, value.car_model)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['car_model'], message: 'Select a valid car model for this vehicle type.' });
  }
  if (!formatPlate(value.registration_plate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['registration_plate'], message: 'Enter a valid registration plate such as KA 03 MN 4521.' });
  }
});

router.post('/payments/create', requireAuth('customer'), paymentLimiter, validate(bookingInput), createPayment);
router.get('/payments/history', requireAuth('customer'), paymentHistory);
router.post('/coupons/validate', requireAuth('customer'), paymentLimiter, validate(bookingInput), validateCoupon);
router.get('/payments/:id/qr', requireAuth('customer'), paymentQr);
router.get('/payments/:id/receipt', requireAuth('customer'), paymentReceipt);
router.post('/payments/:id/launch', requireAuth('customer'), paymentLimiter, validate(z.object({ app_hint: z.string().max(64).optional() })), markPaymentLaunched);
router.post('/payments/:id/verify', requireAuth('customer'), paymentLimiter, verifyPayment);
router.get('/payments/:id', requireAuth('customer'), getPayment);

export default router;
