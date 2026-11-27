import test from 'node:test';
import assert from 'node:assert/strict';
import { carDetailsInvalid, formatPlate, validCarModel } from '../src/utils/carDetails.js';
import { hasOpenJob, mapsUrl, normalizePhone, washerDocId } from '../src/utils/washer.js';

test('valid number plates are formatted and fake plates are rejected', () => {
  assert.equal(formatPlate('ka03mn4521'), 'KA 03 MN 4521');
  assert.equal(formatPlate('22 bh 1234 aa'), '22 BH 1234 AA');
  assert.equal(formatPlate('KNKD434R434'), '');
  assert.equal(formatPlate('KA03MN@@4521'), '');
  assert.equal(formatPlate('KA00MN4521'), '');
  assert.equal(formatPlate('KA03MN0000'), '');
});

test('car models must match the selected vehicle type', () => {
  assert.equal(validCarModel('hatchback', 'Maruti Suzuki Swift'), true);
  assert.equal(validCarModel('suv', 'Maruti Suzuki Swift'), false);
  assert.equal(validCarModel('suv', 'Ford EcoSport'), true);
  assert.equal(validCarModel('suv', 'fake'), false);
});

test('legacy bookings with missing or fake car details are flagged', () => {
  assert.equal(carDetailsInvalid({ car_type: 'sedan', car_model: null, registration_plate: 'KA 03 MN 4521' }), true);
  assert.equal(carDetailsInvalid({ car_type: 'sedan', car_model: 'Honda City', registration_plate: 'KNKD434R434' }), true);
  assert.equal(carDetailsInvalid({ car_type: 'sedan', car_model: 'Honda City', registration_plate: 'KA 03 MN 4521' }), false);
});

test('washer mobile numbers are normalized before reservation', () => {
  assert.equal(normalizePhone('+91 99999 00001'), '9999900001');
  assert.equal(normalizePhone('919999900001'), '9999900001');
  assert.equal(normalizePhone('12345'), '');
  assert.equal(washerDocId('user-1'), 'w_user-1');
});

test('open jobs block a duplicate account merge', () => {
  assert.equal(hasOpenJob([{ job_status: 'in_progress', booking_state: 'confirmed' }]), true);
  assert.equal(hasOpenJob([{ job_status: 'completed', booking_state: 'confirmed' }]), false);
  assert.equal(hasOpenJob([{ job_status: 'assigned', booking_state: 'cancelled' }]), false);
});

test('maps links prefer GPS coordinates and fall back to the saved address', () => {
  assert.match(mapsUrl({ customer_lat: '12.97', customer_lng: '77.59', address: 'Whitefield' }), /destination=12\.97,77\.59/);
  assert.match(mapsUrl({ customer_lat: null, customer_lng: null, address: 'Whitefield, Bengaluru' }), /destination=Whitefield%2C%20Bengaluru/);
  assert.match(mapsUrl({ address: 'Whitefield' }), /travelmode=driving/);
});
