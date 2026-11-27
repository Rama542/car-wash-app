const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const controls = {'#w-model': {value: ''}, '#w-model-other': {value: ''}};
const context = {$: selector => controls[selector], esc: value => value};
const block = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
vm.runInNewContext(block('const CAR_TYPES =', 'const SLOTS =') + '\nthis.car = {formatPlate, validCarModel, CAR_MODELS, OTHER_MODEL};', context);

test('number plates are normalized and obvious fake formats are rejected', () => {
  const {formatPlate} = context.car;
  assert.equal(formatPlate('ka03mn4521'), 'KA 03 MN 4521');
  assert.equal(formatPlate('22 bh 1234 aa'), '22 BH 1234 AA');
  assert.equal(formatPlate('KNKD434R434'), '');
  assert.equal(formatPlate('KA03MN@@4521'), '');
  assert.equal(formatPlate('KA00MN4521'), '');
  assert.equal(formatPlate('KA03MN0000'), '');
});

test('Firestore plate rule accepts the same normalized formats', () => {
  const rules = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
  const pattern = rules.match(/request\.resource\.data\.plate\.matches\('([^']+)'\)/);
  assert.ok(pattern, 'plate format rule exists');
  const allows = new RegExp(pattern[1]);
  for (const plate of ['KA 03 MN 4521', '22 BH 1234 AA']) assert.equal(allows.test(plate), true);
  for (const plate of ['KNKD434R434', 'KA 00 MN 4521', 'KA 03 MN 0000']) assert.equal(allows.test(plate), false);
});

test('model selection matches the chosen vehicle type', () => {
  const {validCarModel, CAR_MODELS, OTHER_MODEL} = context.car;
  controls['#w-model'].value = CAR_MODELS.hatch[0];
  assert.equal(validCarModel('hatch'), true);
  assert.equal(validCarModel('suv'), false);
  controls['#w-model'].value = OTHER_MODEL;
  controls['#w-model-other'].value = 'Ford EcoSport';
  assert.equal(validCarModel('suv'), true);
  controls['#w-model-other'].value = 'fake';
  assert.equal(validCarModel('suv'), false);
});

test('owner duplicate checks normalize phone and full name', () => {
  vm.runInNewContext('const S = {users: [{id: "owner1", phone: "+91 99999 00001"}], washers: [{id: "w_1", ownerId: "owner1", name: "Ravi Kumar"}]};\n' +
    block('const washerNameKey =', 'function localId()') +
    '\nthis.washers = {washerPhoneKey, otherWasherWithPhone, otherWasherWithName};', context);
  const w = context.washers;
  assert.equal(w.washerPhoneKey('+91 99999 00001'), '9999900001');
  assert.equal(w.otherWasherWithPhone('9999900001').id, 'w_1');
  assert.equal(w.otherWasherWithName('  ravi   KUMAR ').id, 'w_1');
  assert.equal(w.otherWasherWithPhone('9999900001', 'w_1'), undefined);
});

test('owner keeps the account with an active job when grouping old duplicates', () => {
  const state = {
    users: [{id: 'owner1', phone: '9999900001'}, {id: 'owner2', phone: '+91 9999900001'}],
    washers: [{id: 'w_1', ownerId: 'owner1', name: 'Ravi Kumar'}, {id: 'w_2', ownerId: 'owner2', name: 'ravi kumar'}],
    bookings: [{id: 'b_1', washerId: 'w_2', status: 'ontheway'}]
  };
  const ownerContext = {state};
  vm.runInNewContext('const S = state; const ACTIVE = ["accepted", "ontheway", "washing"];\n' +
    block('const washerNameKey =', 'function localId()') +
    block('const busyWashers =', 'function renderAdmin()') +
    '\nthis.owner = {washerPhoneGroups, primaryWasher, visibleOwnerWashers};', ownerContext);
  const group = ownerContext.owner.washerPhoneGroups().get('9999900001');
  assert.equal(group.length, 2);
  assert.equal(ownerContext.owner.primaryWasher(group).id, 'w_2');
  assert.deepEqual(Array.from(ownerContext.owner.visibleOwnerWashers(), w => w.id), ['w_2']);
  state.bookings.push({id: 'b_2', washerId: 'w_1', status: 'washing'});
  assert.equal(ownerContext.owner.visibleOwnerWashers().length, 2, 'both active accounts stay visible until jobs finish');
});

function mergeHarness(status) {
  const state = {
    mode: 'local', users: [{id: 'owner1', phone: '9999900001'}, {id: 'owner2', phone: '9999900001'}],
    washers: [{id: 'w_1', ownerId: 'owner1', name: 'Ravi Kumar', status: 'approved', online: true},
      {id: 'w_2', ownerId: 'owner2', name: 'ravi kumar', status: 'approved', online: false}],
    bookings: [{id: 'b_1', washerId: 'w_2', status}]
  };
  const records = new Map([...state.washers.map(w => ['washers/' + w.id, w]), ...state.bookings.map(b => ['bookings/' + b.id, b])]);
  const doc = key => ({id: key.split('/').pop(),
    get: async () => ({exists: records.has(key), data: () => records.get(key)}),
    update: async patch => Object.assign(records.get(key), patch),
    delete: async () => records.delete(key)});
  const db = {doc, collection: name => ({where: (field, op, value) => ({get: async () => {
    const docs = [...records].filter(([key, row]) => key.startsWith(name + '/') && row[field] === value)
      .map(([key, row]) => ({id: key.split('/').pop(), data: () => row}));
    return {docs, size: docs.length};
  }})})};
  const messages = [];
  const c = {state, DB: db, now: () => 123, OPEN: ['requested', 'accepted', 'ontheway', 'washing'],
    toast: message => messages.push(message), write: async fn => {await fn(); return true;}, console};
  vm.runInNewContext('const S = state; const ACTIVE = ["accepted", "ontheway", "washing"];\n' +
    block('const washerNameKey =', 'function localId()') +
    block('const busyWashers =', 'function renderAdmin()') +
    block('async function reserveWasherPhones()', 'async function openBookingDrawer') +
    '\nthis.merge = mergeDuplicateWasher;', c);
  return {merge: c.merge, records, messages};
}

test('owner merge moves completed history and removes the extra account', async () => {
  const h = mergeHarness('done');
  await h.merge('w_2', 'w_1');
  assert.equal(h.records.has('washers/w_2'), false);
  assert.equal(h.records.get('bookings/b_1').washerId, 'w_1');
});

test('owner merge refuses an account with an active job', async () => {
  const h = mergeHarness('ontheway');
  await h.merge('w_2', 'w_1');
  assert.equal(h.records.has('washers/w_2'), true);
  assert.equal(h.records.get('bookings/b_1').washerId, 'w_2');
  assert.match(h.messages[0], /Finish or cancel/);
});

function customerList(state) {
  const c = {state};
  vm.runInNewContext('const S = state; const OPEN = ["requested", "accepted", "ontheway", "washing"];\n' +
    block('const washerNameKey =', 'function localId()') +
    block('function customersList()', 'function adminCustomersHTML()') +
    '\nthis.customers = customersList();', c);
  return c.customers;
}

test('customer list shows one contact for two accounts with the same mobile', () => {
  const rows = customerList({
    users: [
      {id: 'a', role: 'customer', name: 'Ravi Kumar', phone: '9999900001', email: 'ravi.one@example.com'},
      {id: 'b', role: 'customer', name: 'ravi kumar', phone: '+91 99999 00001', email: 'ravi.two@example.com'}
    ],
    bookings: [
      {id: 'job1', customerId: 'a', status: 'done', price: 549, createdAt: 10, area: 'koramangala'},
      {id: 'job2', customerId: 'b', status: 'requested', price: 299, createdAt: 20, area: 'koramangala'}
    ]
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phone, '9999900001');
  assert.equal(rows[0].bookings.length, 2);
  assert.equal(rows[0].done, 1);
  assert.equal(rows[0].spent, 549);
  assert.match(rows[0].searchText, /ravi.two@example.com/);
});

test('customer list keeps distinct contacts without a shared mobile', () => {
  const rows = customerList({
    users: [
      {id: 'a', role: 'customer', name: 'Ravi Kumar', phone: '', email: 'one@example.com'},
      {id: 'b', role: 'customer', name: 'Ravi Kumar', phone: '', email: 'two@example.com'}
    ], bookings: []
  });
  assert.equal(rows.length, 2);
});

test('customer row keeps the booked account as its visible profile', () => {
  const rows = customerList({
    users: [
      {id: 'booked', role: 'customer', name: 'Ravi Kumar', phone: '9999900001', email: 'booked@example.com'},
      {id: 'unused', role: 'customer', name: 'ravi kumar', phone: '9999900001', email: 'unused@example.com'}
    ],
    bookings: [{id: 'job1', customerId: 'booked', status: 'requested', price: 299, createdAt: 10, area: 'koramangala'}]
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'booked');
  assert.equal(rows[0].email, 'booked@example.com');
  assert.equal(rows[0].bookings.length, 1);
});

test('the same account restores car details from bookings and its cloud profile', () => {
  const state = {uid: 'google_uid', bookings: [{customerId: 'google_uid', carType: 'sedan', carColor: 'white',
    carModel: 'Honda City', plate: 'KA 03 MN 4521'}], meDoc: null};
  const c = {S: state, ls: {get: () => ({})}, CAR_MODELS: {sedan: ['Honda City']}, OTHER_MODEL: 'Other / not listed',
    formatPlate: context.car.formatPlate};
  vm.runInNewContext(block('const profKey =', 'const curArea =') + '\nthis.readProfile = profile;', c);
  assert.equal(c.readProfile().model, 'Honda City');
  assert.equal(c.readProfile().plate, 'KA 03 MN 4521');
  state.meDoc = {savedCar: {carType: 'sedan', model: 'Hyundai Verna', modelChoice: 'Hyundai Verna', plate: 'KA 03 AB 1234'}};
  assert.equal(c.readProfile().model, 'Hyundai Verna');
});
