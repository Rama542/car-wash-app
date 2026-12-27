import { Router } from 'express';
import { z } from 'zod';
import { CAR_MODELS, formatPlate, OTHER_MODEL } from '../utils/carDetails.js';
import { availability, carModels, checkPincode, pricing } from '../controllers/bookingController.js';
import { requireAuth } from '../middleware/auth.js';
import { SLOT_TIME_PATTERN } from '../utils/vehicleBooking.js';
import { validate } from '../middleware/validate.js';

const r = Router();
const car = z.enum(['hatchback', 'sedan', 'suv']);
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
// Payments go through /api/payments (Razorpay Payment Links, verified on the server).

export { CAR_MODELS, OTHER_MODEL };
export default r;
