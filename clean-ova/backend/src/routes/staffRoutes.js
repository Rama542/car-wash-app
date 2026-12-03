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
import { idParam, validate } from '../middleware/validate.js';
import { sensitiveLimiter, uploadLimiter } from '../middleware/rateLimit.js';

const r = Router();
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_MAX_FILES = 8;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PHOTO_MAX_BYTES, files: PHOTO_MAX_FILES, fields: 10, fieldSize: 1024, parts: PHOTO_MAX_FILES + 10, headerPairs: 100 },
  // Cheap early reject; the real check is the magic-byte sniff in the controller.
  fileFilter: (_, file, done) => done(null, file.fieldname === 'photos' && /^image\//i.test(file.mimetype || ''))
});

// Multer errors carry no HTTP status and would surface as 500s with internal messages.
const photoUpload = (req, res, next) => upload.array('photos', PHOTO_MAX_FILES)(req, res, error => {
  if (!error) return next();
  if (error instanceof multer.MulterError) {
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 422).json({
      error: tooLarge ? 'Each photo must be 8 MB or smaller.' : `Upload at most ${PHOTO_MAX_FILES} photos at a time.`
    });
  }
  return res.status(400).json({ error: 'Could not read the uploaded photos.' });
});

// Accepts numbers or numeric strings but never null/""/booleans (which z.coerce turns into 0).
const coordinate = (min, max) => z.union([z.number(), z.string().trim().regex(/^-?\d{1,3}(\.\d{1,12})?$/)])
  .transform(Number)
  .pipe(z.number().finite().min(min).max(max));

const phoneSchema = z.string().trim().min(10).max(15).regex(/^[+\d\s-]+$/);

r.post('/register', validate(z.object({
  firebase_id_token: z.string().min(20).max(4096),
  name: z.string().trim().min(2).max(120),
  phone: phoneSchema,
  email: z.string().trim().max(190).email().optional(),
  area: z.string().trim().max(100).optional(),
  vehicle: z.enum(['scooter', 'bike', 'bicycle']).optional()
})), registerWasher);

r.use(requireAuth('staff'));
r.get('/profile', profile);
r.get('/jobs', validate(z.object({ status: z.enum(['upcoming', 'in_progress', 'completed']).optional() }), 'query'), jobs);
r.post('/location', validate(z.object({
  latitude: coordinate(-90, 90),
  longitude: coordinate(-180, 180)
}).refine(point => point.latitude !== 0 || point.longitude !== 0, { message: 'Location unavailable' })), updateLocation);
r.post('/verify-otp', sensitiveLimiter, validate(z.object({
  booking_id: idParam,
  entered_otp: z.string().regex(/^\d{4}$/)
})), verifyStartOtp);
r.post('/upload-photos', uploadLimiter, photoUpload, validate(z.object({
  booking_id: idParam,
  phase: z.enum(['before', 'after'])
})), uploadPhotos);
r.post('/complete-job', validate(z.object({
  booking_id: idParam,
  staff_remarks: z.string().max(2000).optional()
})), complete);

export default r;
