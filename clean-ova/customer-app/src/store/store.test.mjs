// Run with: npm test   (node --test, no device needed)
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.__DEV__ = false;
const { api, errorMessage, onUnauthorized, setToken } = await import('../services/api.js');
const { makeStore } = await import('./index.js');
const { customerApi } = await import('./customerApi.js');
const { goHome, sessionEnded, paymentUpdated, bookingOpened, restartPayment } = await import('./actions.js');
const booking = await import('./bookingSlice.js');
const { paymentStarted } = await import('./checkoutSlice.js');
const { signedIn } = await import('./sessionSlice.js');
const { screenChanged } = await import('./uiSlice.js');

/** Replaces the network with a fake; returns the list of requests made. */
function fakeNetwork(respond) {
  const calls = [];
  api.defaults.adapter = async config => {
    calls.push(config);
    const { status = 200, data } = await respond(config);
    const response = { data, status, statusText: '', headers: {}, config, request: {} };
    if (status >= 400) {
      const error = new Error(`Request failed with status code ${status}`);
      Object.assign(error, { isAxiosError: true, response, config, code: 'ERR_BAD_REQUEST' });
      throw error;
    }
    return response;
  };
  return calls;
}
const call = (store, endpoint, arg) => store.dispatch(customerApi.endpoints[endpoint].initiate(arg, { track: false })).unwrap();
const pricedStore = () => {
  const store = makeStore();
  store.dispatch(booking.billLoaded({ summary: { payableAmountPaise: 49900 }, appliedCoupon: 'SAVE10', note: 'SAVE10 applied' }));
  store.dispatch(booking.idempotencyKeySet('key-1'));
  return store;
};

test('changing any booking detail drops the priced bill, coupon and payment key', () => {
  for (const action of [booking.contactPhoneChanged('9876543210'), booking.dateChosen('2027-01-02'), booking.plateChanged('KA03MN4521'), booking.serviceChosen('deep'), booking.slotChosen('10:00'), booking.pincodeChanged('560001'), booking.addressChanged('New address 12'), booking.carChosen('suv'), booking.carModelChosen('Creta'), booking.otherModelChanged('X')]) {
    const store = pricedStore();
    store.dispatch(action);
    const state = store.getState().booking;
    assert.equal(state.bill, null, action.type);
    assert.equal(state.appliedCoupon, '', action.type);
    assert.equal(state.couponNote, '', action.type);
    assert.equal(state.idempotencyKey, null, action.type);
  }
});

test('choosing the value already selected keeps the bill', () => {
  const store = pricedStore();
  store.dispatch(booking.serviceChosen('normal'));
  assert.equal(store.getState().booking.bill.payableAmountPaise, 49900);
  assert.equal(store.getState().booking.appliedCoupon, 'SAVE10');
});

test('choosing a car type resets the model and the car error', () => {
  const store = makeStore();
  store.dispatch(booking.carModelChosen('Swift'));
  store.dispatch(booking.carErrorSet('bad'));
  store.dispatch(booking.carChosen('sedan'));
  const state = store.getState().booking;
  assert.deepEqual([state.car, state.carModel, state.otherModel, state.carError], ['sedan', '', '', '']);
});

test('inputs are cleaned the same way the old screen cleaned them', () => {
  const store = makeStore();
  store.dispatch(booking.pincodeChanged('56a0067999'));
  store.dispatch(booking.plateChanged('ka 03'));
  store.dispatch(booking.couponCodeChanged('save 10!'));
  const state = store.getState().booking;
  assert.equal(state.pincode, '560067');
  assert.equal(state.plate, 'KA 03');
  assert.equal(state.couponCode, 'SAVE10');
});

test('the payment key is created once per attempt', () => {
  const store = makeStore();
  store.dispatch(booking.idempotencyKeySet('first'));
  store.dispatch(booking.idempotencyKeySet('second'));
  assert.equal(store.getState().booking.idempotencyKey, 'first');
});

test('going home forgets the payment and bill but keeps the address and car', () => {
  const store = pricedStore();
  store.dispatch(booking.addressChanged('12 MG Road, Bengaluru'));
  store.dispatch(booking.billLoaded({ summary: { payableAmountPaise: 1 }, appliedCoupon: 'X' }));
  store.dispatch(paymentStarted({ id: 'p1' }));
  store.dispatch(screenChanged('payment'));
  store.dispatch(goHome());
  const state = store.getState();
  assert.equal(state.ui.screen, 'welcome');
  assert.equal(state.checkout.payment, null);
  assert.equal(state.booking.bill, null);
  assert.equal(state.booking.couponCode, '');
  assert.equal(state.booking.address, '12 MG Road, Bengaluru');
});

test('restarting a payment returns to the time step', () => {
  const store = pricedStore();
  store.dispatch(paymentStarted({ id: 'p1' }));
  store.dispatch(restartPayment());
  assert.equal(store.getState().ui.screen, 'slot');
  assert.equal(store.getState().checkout.payment, null);
});

test('an ended session signs out and shows the sign-in screen', () => {
  const store = pricedStore();
  store.dispatch(signedIn());
  store.dispatch(paymentStarted({ id: 'p1' }));
  store.dispatch(sessionEnded());
  const state = store.getState();
  assert.equal(state.session.signedIn, false);
  assert.equal(state.ui.screen, 'login');
  assert.equal(state.checkout.payment, null);
  assert.equal(state.booking.bill, null);
});

test('a payment status moves to the matching screen; pending stays put', () => {
  const store = makeStore();
  store.dispatch(screenChanged('payment'));
  store.dispatch(paymentUpdated({ id: 'p1', status: 'PENDING' }));
  assert.equal(store.getState().ui.screen, 'payment');
  for (const [status, screen] of [['SUCCESS', 'success'], ['FAILED', 'failed'], ['EXPIRED', 'expired'], ['REFUNDED', 'refund'], ['REFUND_PENDING', 'refund']]) {
    store.dispatch(paymentUpdated({ id: 'p1', status }));
    assert.equal(store.getState().ui.screen, screen, status);
  }
  store.dispatch(paymentUpdated({ status: 'SUCCESS' })); // no id: ignored
  assert.equal(store.getState().checkout.payment.id, 'p1');
});

test('opening a booking: unpaid opens payment, paid opens success, incomplete is ignored', () => {
  const store = makeStore();
  store.dispatch(screenChanged('bookings'));
  store.dispatch(bookingOpened({ id: 'a', status: 'SUCCESS' })); // no booking/summary
  assert.equal(store.getState().ui.screen, 'bookings');
  assert.equal(store.getState().checkout.payment, null);
  store.dispatch(bookingOpened({ id: 'a', status: 'PENDING', booking: {}, summary: {} }));
  assert.equal(store.getState().ui.screen, 'payment');
  store.dispatch(bookingOpened({ id: 'b', status: 'SUCCESS', booking: {}, summary: {} }));
  assert.equal(store.getState().ui.screen, 'success');
  assert.equal(store.getState().checkout.payment.id, 'b');
});

test('pricing is fetched once and served from the cache afterwards', async () => {
  const calls = fakeNetwork(() => ({ data: [{ car_type: 'sedan', service_type: 'normal', price: 499 }] }));
  const store = makeStore();
  const fetchPricing = () => store.dispatch(customerApi.endpoints.getPricing.initiate(undefined, { subscribe: false })).unwrap();
  const [first, second] = await Promise.all([fetchPricing(), fetchPricing()]);
  const third = await fetchPricing();
  assert.equal(calls.length, 1);
  assert.equal(first[0].price, 499);
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
});

test('pricing that is not a list becomes an empty list; history drops rows without an id', async () => {
  fakeNetwork(config => ({ data: config.url === '/get-pricing' ? { oops: true } : [{ id: 'p1' }, null, { status: 'x' }] }));
  const store = makeStore();
  assert.deepEqual(await store.dispatch(customerApi.endpoints.getPricing.initiate(undefined, { subscribe: false })).unwrap(), []);
  assert.deepEqual(await store.dispatch(customerApi.endpoints.getPaymentHistory.initiate(undefined, { subscribe: false })).unwrap(), [{ id: 'p1' }]);
});

test('creating a payment sends the idempotency key and does not keep the result in the store', async () => {
  const calls = fakeNetwork(() => ({ data: { id: 'p1', booking: {}, summary: {} } }));
  const store = makeStore();
  const data = await call(store, 'createPayment', { body: { car_type: 'sedan' }, idempotencyKey: 'cleanova-123' });
  assert.equal(data.id, 'p1');
  assert.equal(calls[0].method, 'post');
  assert.equal(calls[0].url, '/payments/create');
  assert.equal(calls[0].headers['Idempotency-Key'], 'cleanova-123');
  assert.deepEqual(store.getState().customerApi.mutations, {});
});

test('server errors keep the message the customer saw before', async () => {
  fakeNetwork(() => ({ status: 409, data: { error: 'This vehicle already has a booking.' } }));
  const store = makeStore();
  const error = await call(store, 'checkSlot', {}).catch(e => e);
  assert.equal(error.response.status, 409);
  assert.equal(errorMessage(error), 'This vehicle already has a booking.');
  fakeNetwork(() => ({ status: 500, data: { error: 'stack trace' } }));
  assert.equal(errorMessage(await call(store, 'checkSlot', {}).catch(e => e)), 'Our server is having trouble right now. Please try again in a minute.');
});

test('a 401 on a signed-in call marks the session expired and calls the sign-out handler', async () => {
  fakeNetwork(() => ({ status: 401, data: { error: 'Session expired' } }));
  let handled = 0;
  onUnauthorized(() => { handled += 1; });
  setToken('token-1');
  const store = makeStore();
  const error = await call(store, 'verifyPayment', 'p1').catch(e => e);
  setToken(null); onUnauthorized(null);
  assert.equal(handled, 1);
  assert.equal(error.sessionExpired, true);
});

test('an HTML page instead of JSON is reported as a bad response', async () => {
  fakeNetwork(() => ({ data: '<html>captive portal</html>' }));
  const store = makeStore();
  const error = await call(store, 'checkPincode', '560067').catch(e => e);
  assert.equal(error.code, 'ERR_BAD_RESPONSE');
  assert.match(errorMessage(error), /unexpected response/i);
});

test('deleting the account sends DELETE /auth/account and passes a refusal message through', async () => {
  const calls = fakeNetwork(() => ({ data: { deleted: true } }));
  const store = makeStore();
  assert.deepEqual(await call(store, 'deleteAccount'), { deleted: true });
  assert.equal(calls[0].method, 'delete');
  assert.equal(calls[0].url, '/auth/account');
  fakeNetwork(() => ({ status: 409, data: { error: 'You have a paid wash (BK-1) that is not finished yet.' } }));
  const error = await call(store, 'deleteAccount').catch(caught => caught);
  assert.match(errorMessage(error), /paid wash/);
});

test('the contact number keeps digits only, at most 10', () => {
  const store = makeStore();
  store.dispatch(booking.contactPhoneChanged('+91 98765-43210 99'));
  assert.equal(store.getState().booking.contactPhone, '9198765432');
  store.dispatch(booking.contactPhoneChanged('98765 43210'));
  assert.equal(store.getState().booking.contactPhone, '9876543210');
});
