import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../config/db.js';

// Owner-console coupon management. Every handler here is mounted behind requireAuth('admin').
// Money is integer paise; percentages are stored as basis points (10% = 1000 bps).

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const CODE_PATTERN = /^[A-Z0-9-]{3,32}$/;
const MAX_PAISE = 100_000_000; // Rs 10 lakh: far above any car wash order
const MAX_LIMIT = 1_000_000;

const problem = (message, status = 422, extra = {}) => Object.assign(new Error(message), { status, ...extra });

export function audit(req, action, details = {}) {
  console.info(JSON.stringify({ type: 'admin_audit', action, actor: req.user?.email || null, at: new Date().toISOString(), ...details }));
}

export const normalizeCode = value => String(value ?? '').trim().toUpperCase();

export function randomCode(length = 8, prefix = '') {
  let body = '';
  for (let index = 0; index < length; index += 1) body += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return prefix ? `${prefix}-${body}` : body;
}

export function maskPhone(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  return `${'*'.repeat(Math.max(digits.length - 4, 2))}${digits.slice(-4)}`;
}

// Neutralise spreadsheet formula injection, then quote for CSV.
export function csvCell(value) {
  let text = value instanceof Date ? value.toISOString() : String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
export const toCsv = (columns, rows) => [columns.map(csvCell).join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\r\n');

/* ----------------------------- validation ----------------------------- */

const paise = z.coerce.number().int().min(0).max(MAX_PAISE);
const limitValue = z.coerce.number().int().min(1).max(MAX_LIMIT).nullable();
const dateValue = z.union([z.string().trim().max(40), z.date()]).nullable()
  .transform((value, ctx) => {
    if (value === null || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid date' }); return z.NEVER; }
    return date;
  });
const prefixValue = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, 'Prefix must be 1-12 letters or digits').optional().or(z.literal('').transform(() => undefined));

// Fields an admin may set. Anything else in the body is stripped (no mass assignment).
const couponFields = {
  code: z.string().transform(normalizeCode).pipe(z.string().regex(CODE_PATTERN, 'Code must be 3-32 characters: A-Z, 0-9 or -')),
  discount_type: z.enum(['fixed', 'percentage']),
  discount_value_paise: paise.min(1).nullable(),
  discount_percent: z.coerce.number().int().min(1).max(100).nullable(),
  discount_percent_bps: z.coerce.number().int().min(100).max(10000).nullable(),
  max_discount_paise: paise.min(1).nullable(),
  min_order_paise: paise,
  first_booking_only: z.boolean(),
  usage_limit: limitValue,
  per_user_limit: limitValue,
  applicable_service_type: z.enum(['normal', 'deep']).nullable().or(z.literal('').transform(() => null)),
  is_active: z.boolean(),
  valid_from: dateValue,
  valid_until: dateValue,
  internal_note: z.string().trim().max(255).nullable(),
  campaign: z.string().trim().max(80).nullable()
};

const ruleFields = { ...couponFields };
delete ruleFields.code;

export const couponCreateSchema = z.object(couponFields).partial().required({ code: true, discount_type: true });
export const couponUpdateSchema = z.object(couponFields).partial();
export const couponBulkSchema = z.object(ruleFields).partial().required({ discount_type: true }).extend({
  count: z.coerce.number().int().min(1).max(500),
  prefix: prefixValue,
  length: z.coerce.number().int().min(6).max(16).default(8)
});
export const generateCodeSchema = z.object({ prefix: prefixValue, length: z.coerce.number().int().min(6).max(16).default(8) });
export const couponStatusSchema = z.object({ is_active: z.boolean() });
export const couponIdParams = z.object({ id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
export const couponListQuery = z.object({
  status: z.enum(['all', 'active', 'scheduled', 'expired', 'disabled', 'exhausted']).default('all'),
  q: z.string().trim().max(64).optional(),
  batch_id: z.string().trim().regex(/^[a-f0-9-]{36}$/).optional(),
  limit: z.coerce.number().int().min(1).max(250).default(250),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  envelope: z.enum(['0', '1', 'true', 'false']).optional()
});
export const redemptionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
});
export const couponExportQuery = z.object({
  batch_id: z.string().trim().regex(/^[a-f0-9-]{36}$/).optional(),
  status: couponListQuery.shape.status
});

const COLUMNS = ['code', 'discount_type', 'discount_value_paise', 'discount_percent_bps', 'max_discount_paise', 'min_order_paise', 'first_booking_only',
  'usage_limit', 'per_user_limit', 'applicable_service_type', 'is_active', 'valid_from', 'valid_until', 'internal_note', 'campaign'];

const DEFAULTS = {
  discount_value_paise: null, discount_percent_bps: null, max_discount_paise: null, min_order_paise: 0, first_booking_only: false,
  usage_limit: null, per_user_limit: null, applicable_service_type: null, is_active: true, valid_from: null, valid_until: null,
  internal_note: null, campaign: null
};

/**
 * Merge input over an existing row (or defaults), then enforce the cross-field rules.
 * Returns a clean object containing only COLUMNS.
 */
export function resolveCoupon(input, existing = null) {
  const base = existing ? Object.fromEntries(COLUMNS.map(column => [column, existing[column] ?? DEFAULTS[column] ?? null])) : { ...DEFAULTS };
  const merged = { ...base };
  for (const column of COLUMNS) if (input[column] !== undefined) merged[column] = input[column];
  if (input.discount_percent !== undefined) merged.discount_percent_bps = input.discount_percent === null ? null : input.discount_percent * 100;
  merged.first_booking_only = Boolean(Number(merged.first_booking_only));
  merged.is_active = Boolean(Number(merged.is_active));
  for (const key of ['valid_from', 'valid_until']) if (merged[key] && !(merged[key] instanceof Date)) merged[key] = new Date(merged[key]);

  if (merged.discount_type === 'fixed') {
    if (!merged.discount_value_paise) throw problem('A fixed coupon needs a discount amount.');
    merged.discount_percent_bps = null;
    merged.max_discount_paise = null;
  } else {
    if (!merged.discount_percent_bps) throw problem('A percentage coupon needs a discount percent between 1 and 100.');
    merged.discount_value_paise = null;
  }
  if (merged.valid_from && merged.valid_until && merged.valid_until.getTime() <= merged.valid_from.getTime()) {
    throw problem('"Valid until" must be after "valid from".');
  }
  if (merged.usage_limit !== null && merged.per_user_limit !== null && Number(merged.per_user_limit) > Number(merged.usage_limit)) {
    throw problem('Per-customer limit cannot exceed the total usage limit.');
  }
  return merged;
}

/* ----------------------------- queries ----------------------------- */

const STATS_SELECT = `SELECT c.*, COALESCE(r.redemptions,0) AS redemptions, COALESCE(r.total_discount_paise,0) AS total_discount_paise, r.last_used_at
  FROM coupons c LEFT JOIN (
    SELECT coupon_id, COUNT(*) AS redemptions, SUM(discount_paise) AS total_discount_paise, MAX(redeemed_at) AS last_used_at
    FROM coupon_redemptions GROUP BY coupon_id
  ) r ON r.coupon_id=c.id`;

const STATUS_WHERE = {
  all: '1=1',
  disabled: 'c.is_active=0',
  expired: 'c.is_active=1 AND c.valid_until IS NOT NULL AND c.valid_until<=UTC_TIMESTAMP()',
  scheduled: 'c.is_active=1 AND c.valid_from IS NOT NULL AND c.valid_from>UTC_TIMESTAMP() AND (c.valid_until IS NULL OR c.valid_until>UTC_TIMESTAMP())',
  exhausted: 'c.is_active=1 AND c.usage_limit IS NOT NULL AND COALESCE(r.redemptions,0)>=c.usage_limit',
  active: `c.is_active=1 AND (c.valid_from IS NULL OR c.valid_from<=UTC_TIMESTAMP()) AND (c.valid_until IS NULL OR c.valid_until>UTC_TIMESTAMP())
    AND (c.usage_limit IS NULL OR COALESCE(r.redemptions,0)<c.usage_limit)`
};

export function couponState(row, now = Date.now()) {
  if (!Number(row.is_active)) return 'disabled';
  if (row.valid_until && new Date(row.valid_until).getTime() <= now) return 'expired';
  if (row.valid_from && new Date(row.valid_from).getTime() > now) return 'scheduled';
  if (row.usage_limit !== null && row.usage_limit !== undefined && Number(row.redemptions || 0) >= Number(row.usage_limit)) return 'exhausted';
  return 'active';
}

export function withStats(row) {
  const redemptions = Number(row.redemptions || 0);
  return {
    ...row,
    redemptions,
    total_discount_paise: Number(row.total_discount_paise || 0),
    last_used_at: row.last_used_at || null,
    remaining_uses: row.usage_limit === null || row.usage_limit === undefined ? null : Math.max(Number(row.usage_limit) - redemptions, 0),
    discount_percent: row.discount_percent_bps === null || row.discount_percent_bps === undefined ? null : Number(row.discount_percent_bps) / 100,
    state: couponState({ ...row, redemptions })
  };
}

function listFilter(query) {
  const where = [STATUS_WHERE[query.status || 'all']];
  const params = [];
  if (query.q) {
    const like = `%${query.q.replace(/[\\%_]/g, match => `\\${match}`)}%`;
    where.push('(c.code LIKE ? OR c.campaign LIKE ?)');
    params.push(like, like);
  }
  if (query.batch_id) { where.push('c.batch_id=?'); params.push(query.batch_id); }
  return { where: where.join(' AND '), params };
}

async function loadCoupon(executor, id, lock = false) {
  const [[row]] = await executor.execute(`SELECT * FROM coupons WHERE id=?${lock ? ' FOR UPDATE' : ''}`, [id]);
  return row || null;
}

async function usageCount(executor, id) {
  const [[usage]] = await executor.execute(
    'SELECT (SELECT COUNT(*) FROM coupon_redemptions WHERE coupon_id=?) AS redemptions, (SELECT COUNT(*) FROM payments WHERE coupon_id=?) AS payments',
    [id, id]
  );
  return { redemptions: Number(usage?.redemptions || 0), payments: Number(usage?.payments || 0) };
}

const isDuplicate = error => error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062;
const values = coupon => COLUMNS.map(column => coupon[column]);

/* ----------------------------- handlers ----------------------------- */

export async function listCoupons(req, res, next) {
  try {
    const query = req.query;
    const { where, params } = listFilter(query);
    // limit/offset are zod-validated integers; inlined because some MySQL 8 builds reject LIMIT placeholders in prepared statements.
    const [rows] = await db.execute(`${STATS_SELECT} WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ${Number(query.limit)} OFFSET ${Number(query.offset)}`, params);
    const items = rows.map(withStats);
    if (query.envelope === '1' || query.envelope === 'true') {
      const [[count]] = await db.execute(`SELECT COUNT(*) AS total FROM coupons c LEFT JOIN (SELECT coupon_id, COUNT(*) AS redemptions FROM coupon_redemptions GROUP BY coupon_id) r ON r.coupon_id=c.id WHERE ${where}`, params);
      return res.json({ items, total: Number(count?.total || 0), limit: query.limit, offset: query.offset });
    }
    return res.json(items); // legacy shape: plain array
  } catch (error) { return next(error); }
}

export async function getCoupon(req, res, next) {
  try {
    const [[row]] = await db.execute(`${STATS_SELECT} WHERE c.id=?`, [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Coupon was not found' });
    return res.json(withStats(row));
  } catch (error) { return next(error); }
}

export async function couponRedemptions(req, res, next) {
  try {
    const { limit, offset } = req.query;
    const coupon = await loadCoupon(db, req.params.id);
    if (!coupon) return res.status(404).json({ error: 'Coupon was not found' });
    const [rows] = await db.execute(
      `SELECT r.id, r.discount_paise, r.redeemed_at, u.phone, b.booking_code, p.payment_reference, p.amount_in_paise
       FROM coupon_redemptions r JOIN users u ON u.id=r.user_id JOIN payments p ON p.id=r.payment_id LEFT JOIN bookings b ON b.id=p.booking_id
       WHERE r.coupon_id=? ORDER BY r.redeemed_at DESC, r.id DESC LIMIT ${Number(limit)} OFFSET ${Number(offset)}`,
      [req.params.id]
    );
    const [[count]] = await db.execute('SELECT COUNT(*) AS total FROM coupon_redemptions WHERE coupon_id=?', [req.params.id]);
    return res.json({
      coupon: { id: coupon.id, code: coupon.code },
      total: Number(count?.total || 0), limit, offset,
      items: rows.map(row => ({
        id: row.id,
        customer_phone: maskPhone(row.phone),
        booking_code: row.booking_code || null,
        payment_reference: row.payment_reference,
        amount_in_paise: Number(row.amount_in_paise || 0),
        discount_paise: Number(row.discount_paise || 0),
        redeemed_at: row.redeemed_at
      }))
    });
  } catch (error) { return next(error); }
}

export async function createCoupon(req, res, next) {
  try {
    const coupon = resolveCoupon(req.body);
    const [result] = await db.execute(
      `INSERT INTO coupons(${COLUMNS.join(',')},created_by) VALUES(${COLUMNS.map(() => '?').join(',')},?)`,
      [...values(coupon), req.user?.email || null]
    );
    audit(req, 'coupon.create', { coupon_id: result.insertId, code: coupon.code });
    return res.status(201).json({ success: true, id: result.insertId, code: coupon.code });
  } catch (error) {
    if (isDuplicate(error)) return res.status(409).json({ error: 'A coupon with this code already exists' });
    return next(error);
  }
}

export async function updateCoupon(req, res, next) {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const existing = await loadCoupon(connection, req.params.id, true);
    if (!existing) { await connection.rollback(); return res.status(404).json({ error: 'Coupon was not found' }); }
    const coupon = resolveCoupon(req.body, existing);
    if (coupon.code !== existing.code) {
      const usage = await usageCount(connection, existing.id);
      if (usage.redemptions || usage.payments) throw problem('This coupon has been used, so its code cannot change. Create a new coupon instead.', 409);
    }
    await connection.execute(`UPDATE coupons SET ${COLUMNS.map(column => `${column}=?`).join(',')} WHERE id=?`, [...values(coupon), existing.id]);
    await connection.commit();
    audit(req, 'coupon.update', { coupon_id: existing.id, code: coupon.code, fields: Object.keys(req.body) });
    return res.json({ success: true, id: Number(existing.id), code: coupon.code });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (isDuplicate(error)) return res.status(409).json({ error: 'A coupon with this code already exists' });
    return next(error);
  } finally { connection?.release(); }
}

export async function setCouponStatus(req, res, next) {
  try {
    const [result] = await db.execute('UPDATE coupons SET is_active=? WHERE id=?', [req.body.is_active, req.params.id]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Coupon was not found' });
    audit(req, req.body.is_active ? 'coupon.enable' : 'coupon.disable', { coupon_id: req.params.id });
    return res.json({ success: true, id: req.params.id, is_active: req.body.is_active });
  } catch (error) { return next(error); }
}

export async function expireCoupon(req, res, next) {
  try {
    // Pull valid_from back too when it is in the future, so valid_until > valid_from still holds.
    const [result] = await db.execute(
      'UPDATE coupons SET valid_until=UTC_TIMESTAMP(), valid_from=IF(valid_from IS NOT NULL AND valid_from>=UTC_TIMESTAMP(), UTC_TIMESTAMP() - INTERVAL 1 SECOND, valid_from) WHERE id=?',
      [req.params.id]
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Coupon was not found' });
    audit(req, 'coupon.expire', { coupon_id: req.params.id });
    return res.json({ success: true, id: req.params.id });
  } catch (error) { return next(error); }
}

export async function deleteCoupon(req, res, next) {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const existing = await loadCoupon(connection, req.params.id, true);
    if (!existing) { await connection.rollback(); return res.status(404).json({ error: 'Coupon was not found' }); }
    const usage = await usageCount(connection, existing.id);
    if (usage.redemptions || usage.payments) {
      await connection.rollback();
      return res.status(409).json({ error: 'This coupon has been used and cannot be deleted. Disable it instead.', redemptions: usage.redemptions });
    }
    await connection.execute('DELETE FROM coupons WHERE id=?', [existing.id]);
    await connection.commit();
    audit(req, 'coupon.delete', { coupon_id: existing.id, code: existing.code });
    return res.json({ success: true, id: Number(existing.id) });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (error?.code === 'ER_ROW_IS_REFERENCED_2' || error?.errno === 1451) return res.status(409).json({ error: 'This coupon has been used and cannot be deleted. Disable it instead.' });
    return next(error);
  } finally { connection?.release(); }
}

async function existingCodes(executor, codes) {
  if (!codes.length) return new Set();
  const [rows] = await executor.execute(`SELECT code FROM coupons WHERE code IN (${codes.map(() => '?').join(',')})`, codes);
  return new Set(rows.map(row => row.code));
}

/** Produce `count` codes unique among themselves and against the database. */
export async function uniqueCodes(executor, count, length, prefix) {
  const codes = new Set();
  for (let attempt = 0; attempt < 10 && codes.size < count; attempt += 1) {
    const fresh = new Set();
    while (codes.size + fresh.size < count) {
      const code = randomCode(length, prefix);
      if (!codes.has(code)) fresh.add(code);
    }
    const taken = await existingCodes(executor, [...fresh]);
    for (const code of fresh) if (!taken.has(code)) codes.add(code);
  }
  if (codes.size < count) throw problem('Could not generate enough unique codes. Try a longer code length.', 409);
  return [...codes];
}

export async function generateCouponCode(req, res, next) {
  try {
    const { prefix, length } = req.body;
    const [code] = await uniqueCodes(db, 1, length, prefix);
    return res.json({ code });
  } catch (error) { return next(error); }
}

export async function bulkCreateCoupons(req, res, next) {
  const { count, prefix, length, ...rules } = req.body;
  let template;
  try {
    // Bulk codes are single-use unless the owner explicitly set the limits (null = unlimited).
    template = resolveCoupon({
      ...rules,
      code: 'TEMPLATE',
      usage_limit: rules.usage_limit === undefined ? 1 : rules.usage_limit,
      per_user_limit: rules.per_user_limit === undefined ? 1 : rules.per_user_limit
    });
  } catch (error) { return next(error); }
  const batchId = randomUUID();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let connection;
    try {
      connection = await db.getConnection();
      await connection.beginTransaction();
      const codes = await uniqueCodes(connection, count, length, prefix);
      const columns = [...COLUMNS, 'batch_id', 'created_by'];
      const rows = codes.map(code => [...values({ ...template, code }), batchId, req.user?.email || null]);
      await connection.query(`INSERT INTO coupons(${columns.join(',')}) VALUES ?`, [rows]);
      await connection.commit();
      audit(req, 'coupon.bulk_create', { batch_id: batchId, count: codes.length, prefix: prefix || null });
      return res.status(201).json({ success: true, batch_id: batchId, count: codes.length, codes });
    } catch (error) {
      if (connection) await connection.rollback().catch(() => {});
      if (isDuplicate(error) && attempt < 2) continue; // a concurrent insert took one of our codes: regenerate
      return next(error);
    } finally { connection?.release(); }
  }
  return next(problem('Could not generate unique codes. Try again.', 409));
}

export async function exportCoupons(req, res, next) {
  try {
    const { where, params } = listFilter({ status: req.query.status, batch_id: req.query.batch_id });
    const [rows] = await db.execute(`${STATS_SELECT} WHERE ${where} ORDER BY c.id LIMIT 5000`, params);
    const columns = ['code', 'state', 'discount_type', 'discount_value_paise', 'discount_percent', 'max_discount_paise', 'min_order_paise', 'usage_limit', 'per_user_limit',
      'first_booking_only', 'applicable_service_type', 'valid_from', 'valid_until', 'campaign', 'redemptions', 'total_discount_paise', 'batch_id'];
    audit(req, 'coupon.export', { batch_id: req.query.batch_id || null, rows: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="clean-ova-coupons${req.query.batch_id ? `-${req.query.batch_id.slice(0, 8)}` : ''}.csv"`);
    return res.send(toCsv(columns, rows.map(withStats)));
  } catch (error) { return next(error); }
}
