import {Router} from 'express'; import {z} from 'zod'; import {firebaseLogin,verifyPhoneToken} from '../controllers/authController.js'; import {validate} from '../middleware/validate.js';
const r=Router(); const schema=z.object({firebase_id_token:z.string().min(20),app_role:z.enum(['customer','staff','admin']),fcm_token:z.string().optional()});
r.post('/firebase',validate(schema),firebaseLogin); r.post('/verify-phone-token',validate(schema.omit({app_role:true}).extend({fcm_token:z.string().optional()})),verifyPhoneToken); export default r;
