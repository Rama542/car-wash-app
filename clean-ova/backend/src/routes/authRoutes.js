import { Router } from 'express';
import { z } from 'zod';
import { firebaseLogin, verifyPhoneToken } from '../controllers/authController.js';
import { validate } from '../middleware/validate.js';

const r = Router();
const firebaseIdToken = z.string().min(20).max(4096);
const fcmToken = z.string().max(4096).optional();
const schema = z.object({ firebase_id_token: firebaseIdToken, app_role: z.enum(['customer', 'staff', 'admin']), fcm_token: fcmToken });

r.post('/firebase', validate(schema), firebaseLogin);
r.post('/verify-phone-token', validate(z.object({ firebase_id_token: firebaseIdToken, fcm_token: fcmToken })), verifyPhoneToken);

export default r;
