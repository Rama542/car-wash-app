import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_SLOTS, bookingDays, dayLabel, indiaDate, slotsFor } from './schedule.js';

// 15 Dec 2026, given as India time.
const at = time => Date.parse(`2026-12-15T${time}:00+05:30`);

test('in the morning today is bookable and keeps only future slots', () => {
  const now = at('10:10');
  assert.equal(indiaDate(0, now), '2026-12-15');
  assert.deepEqual(slotsFor('2026-12-15', now), ['10:30', '11:00', '11:30', '14:00', '14:30', '15:00', '15:30', '16:00']);
  assert.equal(bookingDays(now)[0].label, 'Today');
  assert.equal(bookingDays(now).length, 7);
});

test('late in the evening customers can still book: tomorrow comes first', () => {
  const now = at('22:49');
  const days = bookingDays(now);
  assert.deepEqual(days[0], { date: '2026-12-16', label: 'Tomorrow' });
  assert.equal(days.length, 6);
  assert.deepEqual(slotsFor('2026-12-16', now), ALL_SLOTS);
});

test('a slot that has started is gone; one starting later is kept', () => {
  assert.ok(!slotsFor('2026-12-15', at('16:00')).includes('16:00'));
  assert.deepEqual(slotsFor('2026-12-15', at('15:59')), ['16:00']);
});

test('India date rolls over at India midnight, not UTC midnight', () => {
  assert.equal(indiaDate(0, Date.parse('2026-12-15T19:00:00Z')), '2026-12-16'); // 00:30 IST
});

test('day labels', () => {
  const now = at('09:00');
  assert.equal(dayLabel('2026-12-15', now), 'Today');
  assert.equal(dayLabel('2026-12-16', now), 'Tomorrow');
  assert.equal(dayLabel('2026-12-17', now), 'Thu 17 Dec');
  assert.equal(dayLabel('2027-01-01', now), 'Fri 1 Jan');
});
