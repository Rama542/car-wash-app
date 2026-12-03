import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTIVE_BOOKING_CONDITION,
  VEHICLE_BOOKING_CONFLICT_MESSAGE,
  VEHICLE_OWNERSHIP_ERROR_MESSAGE,
  bookingInterval,
  intervalsOverlap,
  normalizeVehiclePlate
} from '../src/utils/vehicleBooking.js';
import { assertVehicleSlotAvailable } from '../src/services/vehicleBookingGuard.js';

const booking = { registration_plate: 'KA 03 MN 4521', booking_date: '2026-11-27', time_slot: '17:00' };

function createSharedLock() {
  let locked = false;
  const waiters = [];
  return {
    async acquire() {
      if (!locked) { locked = true; return; }
      await new Promise(resolve => waiters.push(resolve));
      locked = true;
    },
    release() {
      const next = waiters.shift();
      if (next) next();
      else locked = false;
    }
  };
}

function fakeConnection(rows = [], lock = createSharedLock(), ownerRows = []) {
  const calls = [];
  return {
    calls,
    releaseLock() { lock.release(); },
    async execute(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('vehicle_slot_locks') && sql.includes('FOR UPDATE')) {
        await lock.acquire();
        return [[{ vehicle_key: params[0] }]];
      }
      if (sql.includes('SELECT user_id FROM bookings')) return [ownerRows];
      if (sql.includes('FROM bookings')) {
        const requestedEnd = new Date(params[1]).getTime();
        const requestedStart = new Date(params[2]).getTime();
        const conflict = rows.some(row => row.plate.toUpperCase().replace(/[ -]/g, '') === params[0] &&
          !['cancelled', 'completed'].includes(row.job_status || 'assigned') &&
          row.payment_status !== 'refunded' &&
          ((row.booking_state || 'confirmed') === 'confirmed' ||
            (row.booking_state === 'reserved' && new Date(row.payment_hold_until).getTime() > Date.now())) &&
          new Date(row.start).getTime() < requestedEnd && new Date(row.end).getTime() > requestedStart);
        return [conflict ? [{ id: 7, booking_code: 'GG-7' }] : []];
      }
      return [[{ affectedRows: 1 }]];
    }
  };
}

test('overlap uses strict interval bounds and allows adjacent slots', () => {
  assert.equal(intervalsOverlap('2026-11-27T17:00:00Z', '2026-11-27T19:00:00Z', '2026-11-27T17:30:00Z', '2026-11-27T18:30:00Z'), true);
  assert.equal(intervalsOverlap('2026-11-27T17:00:00Z', '2026-11-27T19:00:00Z', '2026-11-27T19:00:00Z', '2026-11-27T20:00:00Z'), false);
  assert.equal(intervalsOverlap('2026-11-27T17:00:00Z', '2026-11-27T19:00:00Z', '2026-11-27T16:00:00Z', '2026-11-27T17:00:00Z'), false);
  assert.equal(intervalsOverlap('2026-11-27T17:00:00Z', '2026-11-27T19:00:00Z', '2026-11-27T16:30:00Z', '2026-11-27T17:30:00Z'), true);
});

test('clean-ova slots become 30-minute intervals and plates normalize', () => {
  const interval = bookingInterval(booking);
  assert.equal(interval.start.toISOString(), '2026-11-27T17:00:00.000Z');
  assert.equal(interval.end.toISOString(), '2026-11-27T17:30:00.000Z');
  assert.equal(normalizeVehiclePlate('ka03mn4521'), 'KA 03 MN 4521');
  assert.throws(() => bookingInterval({ ...booking, time_slot: '25:00' }), { status: 422 });
});

test('active booking filter excludes cancelled, completed and refunded records', () => {
  assert.match(ACTIVE_BOOKING_CONDITION, /job_status NOT IN \('cancelled','completed'\)/);
  assert.match(ACTIVE_BOOKING_CONDITION, /payment_status <> 'refunded'/);
  assert.match(ACTIVE_BOOKING_CONDITION, /booking_state = 'confirmed'/);
  assert.match(ACTIVE_BOOKING_CONDITION, /payment_hold_until > UTC_TIMESTAMP\(\)/);
});

test('same vehicle with overlapping interval returns the exact conflict message', async () => {
  const connection = fakeConnection([{ plate: 'KA 03 MN 4521', start: '2026-11-27T17:15:00Z', end: '2026-11-27T17:45:00Z' }]);
  await assert.rejects(assertVehicleSlotAvailable(connection, booking), error => {
    assert.equal(error.message, VEHICLE_BOOKING_CONFLICT_MESSAGE);
    assert.equal(error.status, 409);
    return true;
  });
  assert.equal(connection.calls.some(call => call.sql.includes('b.starts_at < ? AND b.ends_at > ?')), true);
  const query = connection.calls.find(call => call.sql.includes('b.starts_at < ? AND b.ends_at > ?'));
  assert.equal(query.params[1].toISOString(), '2026-11-27T17:30:00.000Z');
  assert.equal(query.params[2].toISOString(), '2026-11-27T17:00:00.000Z');
});

for (const [label, row, expectedConflict] of [
  ['same service and slot', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', service: 'normal' }, true],
  ['different service and same slot', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', service: 'deep' }, true],
  ['partial overlap at start', { start: '2026-11-27T16:45:00Z', end: '2026-11-27T17:15:00Z' }, true],
  ['partial overlap at end', { start: '2026-11-27T17:15:00Z', end: '2026-11-27T17:45:00Z' }, true],
  ['fully enclosing slot', { start: '2026-11-27T16:00:00Z', end: '2026-11-27T18:00:00Z' }, true],
  ['adjacent earlier slot', { start: '2026-11-27T16:30:00Z', end: '2026-11-27T17:00:00Z' }, false],
  ['adjacent later slot', { start: '2026-11-27T17:30:00Z', end: '2026-11-27T18:00:00Z' }, false],
  ['different date', { start: '2026-11-28T17:00:00Z', end: '2026-11-28T17:30:00Z' }, false],
  ['cancelled booking', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', job_status: 'cancelled' }, false],
  ['completed booking', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', job_status: 'completed' }, false],
  ['in-progress booking', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', job_status: 'in_progress' }, true],
  ['expired reservation', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', booking_state: 'reserved', payment_hold_until: '2020-01-01T00:00:00Z' }, false],
  ['active reservation', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', booking_state: 'reserved', payment_hold_until: '2099-01-01T00:00:00Z' }, true],
  ['refunded booking', { start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z', payment_status: 'refunded' }, false]
]) {
  test(`${label} ${expectedConflict ? 'blocks' : 'allows'} the same vehicle`, async () => {
    const connection = fakeConnection([{ plate: 'KA 03 MN 4521', ...row }]);
    if (expectedConflict) await assert.rejects(assertVehicleSlotAvailable(connection, booking), { status: 409 });
    else await assertVehicleSlotAvailable(connection, booking);
  });
}

test('another vehicle may use the same time slot', async () => {
  const connection = fakeConnection([{ plate: 'KA 05 AB 1234', start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z' }]);
  await assertVehicleSlotAvailable(connection, booking);
});

test('legacy plate spacing and case cannot bypass a booking conflict', async () => {
  const connection = fakeConnection([{ plate: 'ka03mn4521', start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z' }]);
  await assert.rejects(assertVehicleSlotAvailable(connection, booking), { status: 409 });
  const query = connection.calls.find(call => call.sql.includes('b.starts_at < ?'));
  // plate_compact is a generated column (database/011_indexes.sql): UPPER(plate) without spaces or hyphens.
  assert.match(query.sql, /b\.plate_compact=\?/);
  const migration = readFileSync(new URL('../database/011_indexes.sql', import.meta.url), 'utf8');
  assert.match(migration, /plate_compact VARCHAR\(32\) GENERATED ALWAYS AS \(UPPER\(REPLACE\(REPLACE\(registration_plate, '' '', ''''\), ''-'', ''''\)\)\)/);
  assert.equal(query.params[0], 'KA03MN4521');
});

test('adjacent booking for the same vehicle is allowed', async () => {
  const connection = fakeConnection([{ plate: 'KA 03 MN 4521', start: '2026-11-27T16:30:00Z', end: '2026-11-27T17:00:00Z' }]);
  const result = await assertVehicleSlotAvailable(connection, booking);
  assert.equal(result.plate, 'KA 03 MN 4521');
  assert.equal(connection.calls.some(call => call.sql.includes('FOR UPDATE')), true);
});

test('invalid vehicle identity is rejected before touching the database', async () => {
  const connection = fakeConnection();
  await assert.rejects(assertVehicleSlotAvailable(connection, { ...booking, registration_plate: 'not-a-plate' }), { status: 422 });
  assert.equal(connection.calls.length, 0);
});

test('a plate already booked by another customer is rejected as unowned', async () => {
  const connection = fakeConnection([], createSharedLock(), [{ user_id: 42 }]);
  await assert.rejects(assertVehicleSlotAvailable(connection, booking, { expectedUserId: 7 }), error => {
    assert.equal(error.message, VEHICLE_OWNERSHIP_ERROR_MESSAGE);
    assert.equal(error.status, 422);
    return true;
  });
});

test('a plate previously booked by the same customer remains bookable', async () => {
  const connection = fakeConnection([], createSharedLock(), [{ user_id: 7 }]);
  const result = await assertVehicleSlotAvailable(connection, booking, { expectedUserId: 7 });
  assert.equal(result.plate, 'KA 03 MN 4521');
});

test('two simultaneous reservations for one vehicle serialize and only one succeeds', async () => {
  const rows = [];
  const lock = createSharedLock();
  const reserve = async () => {
    const connection = fakeConnection(rows, lock);
    try {
      await assertVehicleSlotAvailable(connection, booking);
      rows.push({ plate: 'KA 03 MN 4521', start: '2026-11-27T17:00:00Z', end: '2026-11-27T17:30:00Z' });
      return 'ok';
    } catch (error) {
      if (error.status === 409) return 'conflict';
      throw error;
    } finally { connection.releaseLock(); }
  };
  const results = await Promise.all([reserve(), reserve()]);
  assert.deepEqual(results.sort(), ['conflict', 'ok']);
});
