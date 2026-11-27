import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  complete,
  jobs,
  profile,
  registerWasher,
  updateLocation,
  uploadPhotos,
  verifyStartOtp
} from '../controllers/staffController.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 8 } });

r.post('/register', validate(z.object({
  firebase_id_token: z.string().min(20),
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(10).max(15),
  email: z.string().trim().email().optional(),
  area: z.string().trim().max(100).optional(),
  vehicle: z.enum(['scooter', 'bike', 'bicycle']).optional()
})), registerWasher);

r.use(requireAuth('staff'));
r.get('/profile', profile);
r.get('/jobs', jobs);
r.post('/location', validate(z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180)
})), updateLocation);
r.post('/verify-otp', validate(z.object({
  booking_id: z.coerce.number().int().positive(),
  entered_otp: z.string().regex(/^\d{4}$/)
})), verifyStartOtp);
r.post('/upload-photos', upload.array('photos', 8), uploadPhotos);
r.post('/complete-job', validate(z.object({
  booking_id: z.coerce.number().int().positive(),
  staff_remarks: z.string().max(2000).optional()
})), complete);

export default r;
