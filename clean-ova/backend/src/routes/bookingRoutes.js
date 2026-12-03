import { Router } from 'express';
import { z } from 'zod';
import { CAR_MODELS, formatPlate, OTHER_MODEL, validCarModel } from '../utils/carDetails.js';
import { availability, carModels, checkPincode, createOrder, pricing, verifyPayment } from '../controllers/bookingController.js';
import { requireAuth } from '../middleware/auth.js';
import { SLOT_TIME_PATTERN } from '../utils/vehicleBooking.js';
import { validate } from '../middleware/validate.js';

const r = Router();
const car = z.enum(['hatchback', 'sedan', 'suv']);
const service = z.enum(['normal', 'deep']);
const legacyBooking = z.object({
  car_type: car,
  car_model: z.string().trim().min(2).max(120),
  registration_plate: z.string().trim().max(32),
  service_type: service,
  pincode: z.string().regex(/^\d{6}$/),
  address: z.string().min(8).max(1000),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  booking_date: z.string().date(),
  time_slot: z.string().regex(SLOT_TIME_PATTERN, 'Choose a slot that starts on the hour or half hour.')
}).superRefine((value, context) => {
  if (!validCarModel(value.car_type, value.car_model)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['car_model'], message: 'Select a valid car model for this vehicle type.' });
  }
  if (!formatPlate(value.registration_plate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['registration_plate'], message: 'Enter a valid registration plate such as KA 03 MN 4521.' });
  }
});

r.get('/car-models', carModels);
r.post('/check-pincode', validate(z.object({ pincode: z.string().regex(/^\d{6}$/) })), checkPincode);
r.get('/get-pricing', (req, res, next) => {
  // Express parses ?car_type[]=x into arrays/objects; only a known car type (or none) may reach SQL.
  const carType = req.query.car_type;
  if (carType !== undefined && carType !== '' && !car.safeParse(carType).success) return res.status(422).json({ error: 'Invalid request' });
  return next();
}, pricing);
r.post('/check-slot-availability', requireAuth('customer'), validate(z.object({
  date: z.string().date(),
  time_slot: z.string().regex(SLOT_TIME_PATTERN),
  pincode: z.string().regex(/^\d{6}$/),
  registration_plate: z.string().trim().max(32)
}).superRefine((value, context) => {
  if (!formatPlate(value.registration_plate)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['registration_plate'], message: 'Enter a valid registration plate such as KA 03 MN 4521.' });
  }
})), availability);
r.post('/create-razorpay-order', requireAuth('customer'), validate(legacyBooking), createOrder);
r.post('/verify-payment', requireAuth('customer'), validate(z.object({
  razorpay_order_id: z.string(),
  razorpay_payment_id: z.string(),
  razorpay_signature: z.string()
})), verifyPayment);

export { CAR_MODELS, OTHER_MODEL };
export default r;
