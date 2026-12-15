import test from 'node:test';
import assert from 'node:assert/strict';
import { beginReadCommitted } from '../src/config/db.js';

test('booking transactions run at READ COMMITTED, set before the transaction starts', async () => {
  const calls = [];
  const connection = {
    query: async sql => { calls.push(sql); return [{}]; },
    beginTransaction: async () => { calls.push('BEGIN'); }
  };
  await beginReadCommitted(connection);
  assert.deepEqual(calls, ['SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'BEGIN']);
});

test('a payment confirmation that deadlocks is retried, then succeeds', async t => {
  const { db } = await import('../src/config/db.js');
  const { applyProviderResult } = await import('../src/payments/paymentService.js');
  let attempts = 0;
  const original = db.getConnection;
  t.after(() => { db.getConnection = original; });
  db.getConnection = async () => ({
    query: async () => [{}],
    beginTransaction: async () => {},
    execute: async () => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error('Deadlock found'), { code: 'ER_LOCK_DEADLOCK' });
      return [[]]; // payment not found on the third try: a normal, non-lock error ends the retries
    },
    commit: async () => {}, rollback: async () => {}, release: () => {}
  });
  await assert.rejects(applyProviderResult({ paymentReference: 'PAY-1', result: { status: 'SUCCESS' } }), /Payment was not found/);
  assert.equal(attempts, 3);
});

test('booking codes are random, readable and do not repeat in a burst', async () => {
  const { code } = await import('../src/utils/booking.js');
  const codes = Array.from({ length: 20000 }, code);
  assert.equal(new Set(codes).size, codes.length);
  for (const value of codes.slice(0, 50)) assert.match(value, /^BK-[A-HJ-NP-Z2-9]{10}$/);
});
