const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const rules = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
const start = html.indexOf('const mapPoint =');
const end = html.indexOf('let bookingPin =', start);
const context = {};
vm.runInNewContext(html.slice(start, end) + '\nthis.validatePoint = mapPoint;', context);

test('parking pins accept valid coordinates and reject missing or invalid coordinates', () => {
  const point = context.validatePoint;
  assert.deepEqual(JSON.parse(JSON.stringify(point({latitude: 12.9352, longitude: 77.6245}))), {lat: 12.9352, lng: 77.6245});
  for (const invalid of [null, {}, {latitude: null, longitude: 77}, {latitude: 12, longitude: ''}, {latitude: 91, longitude: 77}, {latitude: 12, longitude: 181}]) {
    assert.equal(point(invalid), null);
  }
});

test('private booking details rules bound both coordinates and keep them off public bookings', () => {
  assert.match(rules, /request\.resource\.data\.keys\(\)\.hasAll\(\['latitude', 'longitude'\]\)/);
  assert.match(rules, /request\.resource\.data\.latitude >= -90/);
  assert.match(rules, /request\.resource\.data\.longitude <= 180/);
  assert.match(html, /private\/details'\)\.set\(\{phone: f\.phone, address: f\.address, \.\.\.\(bookingPin \|\| \{\}\)\}\)/);
});
