import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { sensitiveLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import {
  assignStaff,
  listBookings,
  listServiceAreas,
  saveServiceArea,
  mergeStaff,
  reservePhones,
  setStaffStatus,
  staffDuplicates,
  staffList,
  toggleStaff,
  updatePricing
} from '../controllers/adminController.js';
import {
  adminPaymentSummary,
  adminPayments,
  adminReconciliation,
  adminRefund,
  exportAdminPayments
} from '../controllers/paymentController.js';
import {
  bulkCreateCoupons,
  couponBulkSchema,
  couponCreateSchema,
  couponExportQuery,
  couponIdParams,
  couponListQuery,
  couponRedemptions,
  couponStatusSchema,
  couponUpdateSchema,
  createCoupon,
  deleteCoupon,
  expireCoupon,
  exportCoupons,
  generateCodeSchema,
  generateCouponCode,
  getCoupon,
  listCoupons,
  redemptionQuery,
  setCouponStatus,
  updateCoupon
} from '../controllers/couponController.js';

// Validate req.params / req.query the same way validate() handles bodies (422 on failure, parsed data replaces the raw input).
const check = (part, schema) => (req, res, next) => {
  const result = schema.safeParse(req[part] ?? {});
  if (!result.success) return res.status(422).json({ error: `Invalid ${part === 'params' ? 'path' : part}`, details: result.error.flatten() });
  req[part] = result.data;
  return next();
};
const params = schema => check('params', schema);
const query = schema => check('query', schema);

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const limit = z.coerce.number().int().min(1).max(1000).optional();
const offset = z.coerce.number().int().min(0).max(1_000_000).optional();
const empty = z.object({}).passthrough();

const r = Router();
r.use(requireAuth('admin'));

// Structured audit line for every state-changing admin call (no request bodies, to keep PII out of logs).
r.use((req, res, next) => {
  if (req.method !== 'GET') {
    res.on('finish', () => console.info(JSON.stringify({
      type: 'admin_audit', action: `${req.method} ${req.baseUrl}${req.route?.path || req.path}`, path: req.originalUrl.split('?')[0],
      actor: req.user?.email || null, status: res.statusCode, at: new Date().toISOString()
    })));
  }
  next();
});

r.get('/bookings', query(z.object({
  job_status: z.enum(['assigned', 'in_progress', 'completed', 'cancelled']).optional(),
  booking_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  pincode: z.string().regex(/^\d{6}$/).optional(),
  car_details: z.literal('invalid').optional(),
  limit,
  offset
})), listBookings);
r.get('/staff', staffList);
r.get('/staff/duplicates', staffDuplicates);
r.post('/staff/reserve-phones', validate(empty), reservePhones);
r.post('/staff/merge', validate(z.object({
  source_id: id,
  target_id: id,
  note: z.string().trim().max(255).optional()
})), mergeStaff);
r.post('/staff/status', validate(z.object({
  staff_id: id,
  status: z.enum(['active', 'inactive'])
})), setStaffStatus);
r.post('/assign-staff', validate(z.object({
  booking_id: id,
  staff_id: id
})), assignStaff);
r.post('/pricing', validate(z.object({
  car_type: z.enum(['hatchback', 'sedan', 'suv']),
  service_type: z.enum(['normal', 'deep']),
  price: z.coerce.number().min(1).max(100000).refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'At most two decimals')
})), updatePricing);
r.post('/staff/toggle', validate(z.object({ staff_id: id })), toggleStaff);
r.get('/service-areas', listServiceAreas);
r.post('/service-areas', validate(z.object({
  pincode: z.string().trim().regex(/^[1-9]\d{5}$/, 'Enter a 6-digit pincode.'),
  area_name: z.string().trim().min(2).max(100),
  is_active: z.boolean().optional()
})), saveServiceArea);

const paymentRef = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
r.get('/payments/export', exportAdminPayments);
r.get('/payments/summary', adminPaymentSummary);
r.get('/payments/reconciliation', query(z.object({ run: z.enum(['true', 'false']).optional() })), adminReconciliation);
r.get('/payments', query(z.object({
  status: z.string().regex(/^[A-Z_]{1,32}$/).optional(),
  query: z.string().trim().max(64).optional()
})), adminPayments);
r.post('/payments/:id/refund', sensitiveLimiter, params(paymentRef), validate(z.object({
  amount_in_paise: z.coerce.number().int().min(1).max(100_000_000).nullable().optional(),
  reason: z.string().trim().min(5).max(255)
})), adminRefund);

// Coupons (handlers in couponController.js). Static paths are registered before /:id.
r.get('/coupons', query(couponListQuery), listCoupons);
r.get('/coupons/export', query(couponExportQuery), exportCoupons);
r.post('/coupons/generate-code', validate(generateCodeSchema), generateCouponCode);
r.post('/coupons/bulk', validate(couponBulkSchema), bulkCreateCoupons);
r.post('/coupons', validate(couponCreateSchema), createCoupon);
r.get('/coupons/:id', params(couponIdParams), getCoupon);
r.get('/coupons/:id/redemptions', params(couponIdParams), query(redemptionQuery), couponRedemptions);
r.patch('/coupons/:id', params(couponIdParams), validate(couponUpdateSchema), updateCoupon);
r.post('/coupons/:id/status', params(couponIdParams), validate(couponStatusSchema), setCouponStatus);
r.post('/coupons/:id/expire', params(couponIdParams), validate(empty), expireCoupon);
r.delete('/coupons/:id', params(couponIdParams), deleteCoupon);

export default r;
