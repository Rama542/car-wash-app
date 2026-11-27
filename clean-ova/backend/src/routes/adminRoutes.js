import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  assignStaff,
  listBookings,
  mergeStaff,
  reservePhones,
  setStaffStatus,
  staffDuplicates,
  staffList,
  toggleStaff,
  updatePricing
} from '../controllers/adminController.js';
import {
  adminCoupons,
  adminPaymentSummary,
  adminPayments,
  adminReconciliation,
  adminRefund,
  exportAdminPayments,
  saveAdminCoupon
} from '../controllers/paymentController.js';

const r = Router();
const nullableInteger = z.coerce.number().int().nonnegative().nullable().optional();
const couponSchema = z.object({
  code: z.string().trim().min(2).max(64),
  discount_type: z.enum(['fixed', 'percentage']),
  discount_value_paise: nullableInteger,
  discount_percent_bps: z.coerce.number().int().min(1).max(10000).nullable().optional(),
  max_discount_paise: nullableInteger,
  min_order_paise: nullableInteger,
  first_booking_only: z.boolean().optional(),
  usage_limit: z.coerce.number().int().positive().nullable().optional(),
  per_user_limit: z.coerce.number().int().positive().nullable().optional(),
  applicable_service_type: z.enum(['normal', 'deep']).nullable().optional(),
  is_active: z.boolean().optional(),
  valid_from: z.string().max(40).nullable().optional(),
  valid_until: z.string().max(40).nullable().optional()
});

r.use(requireAuth('admin'));
r.get('/bookings', listBookings);
r.get('/staff', staffList);
r.get('/staff/duplicates', staffDuplicates);
r.post('/staff/reserve-phones', reservePhones);
r.post('/staff/merge', validate(z.object({
  source_id: z.coerce.number().int().positive(),
  target_id: z.coerce.number().int().positive(),
  note: z.string().trim().max(255).optional()
})), mergeStaff);
r.post('/staff/status', validate(z.object({
  staff_id: z.coerce.number().int().positive(),
  status: z.enum(['active', 'inactive'])
})), setStaffStatus);
r.post('/assign-staff', validate(z.object({
  booking_id: z.coerce.number().int().positive(),
  staff_id: z.coerce.number().int().positive()
})), assignStaff);
r.post('/pricing', validate(z.object({
  car_type: z.enum(['hatchback', 'sedan', 'suv']),
  service_type: z.enum(['normal', 'deep']),
  price: z.coerce.number().positive()
})), updatePricing);
r.post('/staff/toggle', validate(z.object({ staff_id: z.coerce.number().int().positive() })), toggleStaff);

r.get('/payments/export', exportAdminPayments);
r.get('/payments/summary', adminPaymentSummary);
r.get('/payments/reconciliation', adminReconciliation);
r.get('/payments', adminPayments);
r.post('/payments/:id/refund', validate(z.object({
  amount_in_paise: nullableInteger,
  reason: z.string().min(5).max(255)
})), adminRefund);
r.get('/coupons', adminCoupons);
r.post('/coupons', validate(couponSchema), saveAdminCoupon);
r.patch('/coupons/:id', validate(couponSchema), saveAdminCoupon);

export default r;
