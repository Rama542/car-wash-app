import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../src/config/db.js';
import { tokenFor } from '../src/middleware/auth.js';
import {
  CODE_ALPHABET,
  CODE_PATTERN,
  couponBulkSchema,
  couponCreateSchema,
  couponState,
  csvCell,
  maskPhone,
  randomCode,
  resolveCoupon,
  uniqueCodes,
  withStats
} from '../src/controllers/couponController.js';

process.env.JWT_SECRET ||= 'test-secret-for-admin-coupon-tests-only-0123456789';
process.env.ADMIN_EMAILS = [process.env.ADMIN_EMAILS, 'admin@example.com'].filter(Boolean).join(',');

/* ---------- pure helpers ---------- */

test('random codes use the unambiguous alphabet and the optional prefix', () => {
  for (let index = 0; index < 200; index += 1) {
    const code = randomCode(8, 'CLEAN');
    assert.match(code, /^CLEAN-[A-Z0-9]{8}$/);
    assert.match(code, CODE_PATTERN);
    for (const char of code.slice(6)) assert.ok(CODE_ALPHABET.includes(char), `unexpected ${char}`);
    assert.doesNotMatch(code.slice(6), /[01OIL]/);
  }
  assert.match(randomCode(6), /^[A-Z0-9]{6}$/);
});

test('create schema normalises code and rejects bad input', () => {
  const ok = couponCreateSchema.parse({ code: ' clean-10 ', discount_type: 'percentage', discount_percent: 10, is_admin: true });
  assert.equal(ok.code, 'CLEAN-10');
  assert.equal('is_admin' in ok, false, 'unknown keys are stripped');
  for (const body of [
    { code: 'ab', discount_type: 'fixed' },
    { code: 'BAD CODE', discount_type: 'fixed' },
    { code: 'X'.repeat(33), discount_type: 'fixed' },
    { code: 'GOOD', discount_type: 'percentage', discount_percent: 101 },
    { code: 'GOOD', discount_type: 'percentage', discount_percent: 0 },
    { code: 'GOOD', discount_type: 'fixed', discount_value_paise: -1 },
    { code: 'GOOD', discount_type: 'fixed', discount_value_paise: 10.5 },
    { code: 'GOOD', discount_type: 'fixed', usage_limit: 0 },
    { code: 'GOOD', discount_type: 'fixed', valid_from: 'not a date' }
  ]) assert.equal(couponCreateSchema.safeParse(body).success, false, JSON.stringify(body));
});

test('resolveCoupon enforces cross-field rules', () => {
  const pct = resolveCoupon(couponCreateSchema.parse({ code: 'PCT', discount_type: 'percentage', discount_percent: 15, max_discount_paise: 5000, discount_value_paise: 999 }));
  assert.equal(pct.discount_percent_bps, 1500);
  assert.equal(pct.discount_value_paise, null);
  assert.equal(pct.max_discount_paise, 5000);
  assert.throws(() => resolveCoupon({ code: 'FIX', discount_type: 'fixed' }), /discount amount/);
  assert.throws(() => resolveCoupon(couponCreateSchema.parse({ code: 'DATES', discount_type: 'fixed', discount_value_paise: 100, valid_from: '2027-01-02T00:00:00Z', valid_until: '2027-01-01T00:00:00Z' })), /after/);
  assert.throws(() => resolveCoupon({ code: 'LIM', discount_type: 'fixed', discount_value_paise: 100, usage_limit: 1, per_user_limit: 2 }), /Per-customer/);
  const merged = resolveCoupon({ is_active: false }, { code: 'OLD', discount_type: 'fixed', discount_value_paise: 5000, min_order_paise: 0, is_active: 1, first_booking_only: 0 });
  assert.equal(merged.code, 'OLD');
  assert.equal(merged.is_active, false);
  assert.equal(merged.discount_value_paise, 5000);
});

test('bulk schema caps count at 500 and length 6..16', () => {
  assert.equal(couponBulkSchema.safeParse({ discount_type: 'fixed', discount_value_paise: 100, count: 501 }).success, false);
  assert.equal(couponBulkSchema.safeParse({ discount_type: 'fixed', discount_value_paise: 100, count: 0 }).success, false);
  assert.equal(couponBulkSchema.safeParse({ discount_type: 'fixed', discount_value_paise: 100, count: 5, prefix: 'bad-prefix' }).success, false);
  const ok = couponBulkSchema.parse({ discount_type: 'fixed', discount_value_paise: 100, count: 5, prefix: 'diwali' });
  assert.equal(ok.prefix, 'DIWALI');
  assert.equal(ok.length, 8);
});

test('CSV cells neutralise spreadsheet formulas', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+91'), '"\'+91"');
  assert.equal(csvCell('-5'), '"\'-5"');
  assert.equal(csvCell('@SUM'), '"\'@SUM"');
  assert.equal(csvCell('CLEAN-ABC'), '"CLEAN-ABC"');
  assert.equal(csvCell(null), '""');
});

test('phones are masked to the last four digits', () => {
  assert.equal(maskPhone('+919876543210'), '********3210');
  assert.equal(maskPhone(null), '');
});

test('coupon state and stats', () => {
  const now = Date.parse('2027-01-01T00:00:00Z');
  assert.equal(couponState({ is_active: 0 }, now), 'disabled');
  assert.equal(couponState({ is_active: 1, valid_until: '2026-12-31T00:00:00Z' }, now), 'expired');
  assert.equal(couponState({ is_active: 1, valid_from: '2027-02-01T00:00:00Z' }, now), 'scheduled');
  assert.equal(couponState({ is_active: 1, usage_limit: 2, redemptions: 2 }, now), 'exhausted');
  assert.equal(couponState({ is_active: 1, usage_limit: null }, now), 'active');
  const stats = withStats({ is_active: 1, usage_limit: 10, redemptions: '3', total_discount_paise: '1500', discount_percent_bps: 1000 });
  assert.equal(stats.remaining_uses, 7);
  assert.equal(stats.total_discount_paise, 1500);
  assert.equal(stats.discount_percent, 10);
});

test('uniqueCodes skips codes already in the database', async () => {
  let calls = 0;
  const fake = { execute: async (_sql, codes) => { calls += 1; return [calls === 1 ? [{ code: codes[0] }] : []]; } };
  const codes = await uniqueCodes(fake, 20, 8, 'X');
  assert.equal(codes.length, 20);
  assert.equal(new Set(codes).size, 20);
  assert.ok(calls >= 2, 'regenerated after a collision');
});

/* ---------- HTTP: auth, validation, 409s (db mocked) ---------- */

async function withServer(run) {
  const { default: adminRoutes } = await import('../src/routes/adminRoutes.js');
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use((error, _req, res, _next) => res.status(Number(error.status) || 500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const original = { execute: db.execute, getConnection: db.getConnection };
  const info = console.info;
  console.info = () => {};
  try { await run(base); } finally {
    db.execute = original.execute; db.getConnection = original.getConnection;
    console.info = info;
    await new Promise(resolve => server.close(resolve));
  }
}
const token = role => tokenFor({ role, email: `${role}@example.com`, id: 1 }, '5m');
const call = (base, path, { method = 'GET', body, role = 'admin' } = {}) => fetch(`${base}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${token(role)}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});

test('admin coupon routes require an admin token', async () => {
  await withServer(async base => {
    db.execute = async () => { throw new Error('db must not be reached'); };
    assert.equal((await call(base, '/coupons', { role: null })).status, 401);
    assert.equal((await call(base, '/coupons', { role: 'customer' })).status, 403);
    assert.equal((await call(base, '/coupons', { method: 'POST', role: 'staff', body: { code: 'ABC', discount_type: 'fixed', discount_value_paise: 100 } })).status, 403);
  });
});

test('non-numeric ids and bad queries are rejected before the database', async () => {
  await withServer(async base => {
    db.execute = async () => { throw new Error('db must not be reached'); };
    assert.equal((await call(base, '/coupons/abc')).status, 422);
    assert.equal((await call(base, '/coupons/1 OR 1=1/redemptions')).status, 422);
    assert.equal((await call(base, '/coupons?status=everything')).status, 422);
    assert.equal((await call(base, '/coupons?limit=100000')).status, 422);
    assert.equal((await call(base, '/bookings?job_status=x')).status, 422);
    assert.equal((await call(base, '/payments/abc;drop/refund', { method: 'POST', body: { reason: 'customer asked' } })).status, 422);
  });
});

test('duplicate coupon code returns 409', async () => {
  await withServer(async base => {
    db.execute = async () => { throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 }); };
    const response = await call(base, '/coupons', { method: 'POST', body: { code: 'clean10', discount_type: 'percentage', discount_percent: 10 } });
    assert.equal(response.status, 409);
  });
});

test('create writes only whitelisted columns with normalised values', async () => {
  await withServer(async base => {
    let captured;
    db.execute = async (sql, params) => { captured = { sql, params }; return [{ insertId: 42 }]; };
    const response = await call(base, '/coupons', { method: 'POST', body: { code: 'welcome50', discount_type: 'fixed', discount_value_paise: 5000, id: 7, created_at: '2000-01-01' } });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { success: true, id: 42, code: 'WELCOME50' });
    assert.doesNotMatch(captured.sql, /created_at|\bid\b/);
    assert.equal(captured.params[0], 'WELCOME50');
    assert.equal(captured.params.at(-1), 'admin@example.com');
  });
});

test('a coupon with redemptions cannot be deleted', async () => {
  await withServer(async base => {
    const statements = [];
    db.getConnection = async () => ({
      beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
      execute: async sql => {
        statements.push(sql);
        if (sql.startsWith('SELECT * FROM coupons')) return [[{ id: 5, code: 'USED' }]];
        if (sql.includes('coupon_redemptions')) return [[{ redemptions: 3, payments: 3 }]];
        throw new Error(`unexpected ${sql}`);
      }
    });
    const response = await call(base, '/coupons/5', { method: 'DELETE' });
    assert.equal(response.status, 409);
    assert.ok(!statements.some(sql => sql.startsWith('DELETE')));
  });
});

test('an unused coupon can be deleted', async () => {
  await withServer(async base => {
    const statements = [];
    db.getConnection = async () => ({
      beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
      execute: async sql => {
        statements.push(sql);
        if (sql.startsWith('SELECT * FROM coupons')) return [[{ id: 6, code: 'FRESH' }]];
        if (sql.includes('coupon_redemptions')) return [[{ redemptions: 0, payments: 0 }]];
        return [{ affectedRows: 1 }];
      }
    });
    const response = await call(base, '/coupons/6', { method: 'DELETE' });
    assert.equal(response.status, 200);
    assert.ok(statements.some(sql => sql.startsWith('DELETE FROM coupons')));
  });
});

test('bulk generation inserts single-use codes in one batch', async () => {
  await withServer(async base => {
    let inserted;
    db.getConnection = async () => ({
      beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
      execute: async () => [[]],
      query: async (sql, [rows]) => { inserted = { sql, rows }; return [{ affectedRows: rows.length }]; }
    });
    const response = await call(base, '/coupons/bulk', { method: 'POST', body: { count: 25, prefix: 'clean', discount_type: 'fixed', discount_value_paise: 10000 } });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.codes.length, 25);
    assert.equal(new Set(body.codes).size, 25);
    assert.ok(body.codes.every(code => /^CLEAN-[A-Z0-9]{8}$/.test(code)));
    assert.equal(inserted.rows.length, 25);
    assert.match(inserted.sql, /batch_id/);
    // usage_limit and per_user_limit default to 1 (single use)
    const columns = inserted.sql.match(/\(([^)]+)\)/)[1].split(',');
    assert.equal(inserted.rows[0][columns.indexOf('usage_limit')], 1);
    assert.equal(inserted.rows[0][columns.indexOf('per_user_limit')], 1);
  });
});

test('changing the code of a used coupon is refused', async () => {
  await withServer(async base => {
    db.getConnection = async () => ({
      beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
      execute: async sql => {
        if (sql.startsWith('SELECT * FROM coupons')) return [[{ id: 9, code: 'OLD', discount_type: 'fixed', discount_value_paise: 100, min_order_paise: 0, is_active: 1, first_booking_only: 0 }]];
        if (sql.includes('coupon_redemptions')) return [[{ redemptions: 1, payments: 1 }]];
        throw new Error(`unexpected ${sql}`);
      }
    });
    const response = await call(base, '/coupons/9', { method: 'PATCH', body: { code: 'NEW' } });
    assert.equal(response.status, 409);
  });
});

/* ---------- service areas ---------- */

test('service areas: admin only, pincode validated, saved as an upsert', async () => {
  await withServer(async base => {
    const calls = [];
    db.execute = async (sql, params) => {
      calls.push({ sql, params });
      return /^SELECT/i.test(sql) ? [[{ pincode: '560067', area_name: 'Kadugodi', is_active: 1 }]] : [{ affectedRows: 1 }];
    };
    assert.equal((await call(base, '/service-areas', { role: 'customer' })).status, 403);
    assert.equal((await call(base, '/service-areas', { method: 'POST', role: 'staff', body: { pincode: '560037', area_name: 'Marathahalli' } })).status, 403);
    assert.equal(calls.length, 0, 'non-admins never reach the database');

    const list = await call(base, '/service-areas');
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), [{ pincode: '560067', area_name: 'Kadugodi', is_active: true }]);

    for (const body of [{ pincode: '56003', area_name: 'X1' }, { pincode: '060037', area_name: 'Bad' }, { pincode: '560037', area_name: '' }]) {
      assert.equal((await call(base, '/service-areas', { method: 'POST', body })).status, 422, JSON.stringify(body));
    }
    assert.equal(calls.length, 1, 'bad input never reaches the database');

    const saved = await call(base, '/service-areas', { method: 'POST', body: { pincode: ' 560037 ', area_name: ' Marathahalli ', is_active: false } });
    assert.ok(saved.status < 300, `status ${saved.status}`);
    const insert = calls.at(-1);
    assert.match(insert.sql, /ON DUPLICATE KEY UPDATE/);
    assert.deepEqual(insert.params, ['560037', 'Marathahalli', false]);
  });
});
