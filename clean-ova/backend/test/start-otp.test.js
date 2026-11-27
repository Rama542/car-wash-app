import test from 'node:test';
import assert from 'node:assert/strict';
import { constantTimeEqual, normalizeStartOtp, START_OTP_ATTEMPT_LIMIT, validStartOtp } from '../src/utils/otp.js';
import { STAFF_JOBS_SELECT } from '../src/utils/staffJobs.js';

test('start OTP accepts only a four-digit code', () => {
  assert.equal(validStartOtp('1234'), true);
  assert.equal(validStartOtp('123'), false);
  assert.equal(validStartOtp('12a4'), false);
  assert.equal(normalizeStartOtp('12a34567'), '1234');
});

test('start OTP comparison rejects every wrong code', () => {
  assert.equal(constantTimeEqual('4821', '4821'), true);
  assert.equal(constantTimeEqual('4821', '4822'), false);
  assert.equal(constantTimeEqual('4821', ''), false);
  assert.equal(constantTimeEqual('4821', '48210'), false);
});

test('washer job API does not expose the customer start OTP', () => {
  assert.equal(START_OTP_ATTEMPT_LIMIT, 5);
  assert.equal(STAFF_JOBS_SELECT.includes('start_otp'), false);
  assert.equal(STAFF_JOBS_SELECT.includes('b.*'), false);
  assert.match(STAFF_JOBS_SELECT, /booking_code/);
  assert.match(STAFF_JOBS_SELECT, /registration_plate/);
});
