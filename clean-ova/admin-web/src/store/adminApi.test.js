// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { api, errorText } from '../api.js';
import { adminApi } from './adminApi.js';

function fakeNetwork(respond = () => ({ data: [] })) {
  const calls = [];
  api.defaults.adapter = async config => {
    calls.push(`${config.method.toUpperCase()} ${config.url}${config.params?.car_details ? '?invalid' : ''}`);
    const { status = 200, data } = respond(config);
    const response = { data, status, statusText: '', headers: {}, config, request: {} };
    if (status >= 400) throw Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response, config });
    return response;
  };
  return calls;
}
const makeStore = () => configureStore({ reducer: { [adminApi.reducerPath]: adminApi.reducer }, middleware: d => d().concat(adminApi.middleware) });
const tick = () => new Promise(resolve => setTimeout(resolve, 30));

/** Opens every dashboard list, as the Dashboard screen does. */
async function openDashboard(store) {
  const endpoints = adminApi.endpoints;
  const subs = [
    store.dispatch(endpoints.getBookings.initiate({})), store.dispatch(endpoints.getBookings.initiate({ invalidOnly: true })),
    store.dispatch(endpoints.getStaff.initiate()), store.dispatch(endpoints.getDuplicates.initiate()), store.dispatch(endpoints.getPricing.initiate()),
    store.dispatch(endpoints.getPayments.initiate()), store.dispatch(endpoints.getPaymentSummary.initiate()),
    store.dispatch(endpoints.getCoupons.initiate({ status: 'all', q: '', offset: 0, limit: 50 }))
  ];
  await Promise.all(subs.map(sub => sub.unwrap()));
  return subs;
}

const refreshedBy = async mutation => {
  const calls = fakeNetwork();
  const store = makeStore();
  const subs = await openDashboard(store);
  calls.length = 0;
  await store.dispatch(mutation).unwrap();
  await tick();
  subs.forEach(sub => sub.unsubscribe());
  return calls.slice(1).sort(); // drop the action's own request
};

test('the dashboard loads each list once', async () => {
  const calls = fakeNetwork();
  const store = makeStore();
  const subs = await openDashboard(store);
  await openDashboard(store); // a second screen asking for the same data reuses it
  subs.forEach(sub => sub.unsubscribe());
  assert.equal(calls.length, 8);
});

test('assigning a washer refreshes only bookings and staff', async () => {
  assert.deepEqual(await refreshedBy(adminApi.endpoints.assignStaff.initiate({ booking_id: 1, staff_id: 2 })),
    ['GET /admin/bookings', 'GET /admin/bookings?invalid', 'GET /admin/staff', 'GET /admin/staff/duplicates']);
});

test('changing a price refreshes only pricing', async () => {
  assert.deepEqual(await refreshedBy(adminApi.endpoints.updatePrice.initiate({ car_type: 'suv', service_type: 'deep', price: 799 })), ['GET /get-pricing']);
});

test('a refund refreshes payments and bookings, not staff or coupons', async () => {
  assert.deepEqual(await refreshedBy(adminApi.endpoints.refundPayment.initiate({ paymentId: 'p1', amount_in_paise: 100, reason: 'customer request' })),
    ['GET /admin/bookings', 'GET /admin/bookings?invalid', 'GET /admin/payments', 'GET /admin/payments/summary']);
});

test('a coupon change refreshes only coupons', async () => {
  assert.deepEqual(await refreshedBy(adminApi.endpoints.expireCoupon.initiate(5)), ['GET /admin/coupons']);
});

test('requests use the right method, path and body', async () => {
  const seen = [];
  api.defaults.adapter = async config => { seen.push([config.method, config.url, config.data ? JSON.parse(config.data) : null, config.params]); return { data: {}, status: 200, headers: {}, config }; };
  const store = makeStore();
  await store.dispatch(adminApi.endpoints.refundPayment.initiate({ paymentId: 'a/b', amount_in_paise: 500, reason: 'duplicate' })).unwrap();
  await store.dispatch(adminApi.endpoints.setCouponActive.initiate({ couponId: 9, active: false })).unwrap();
  await store.dispatch(adminApi.endpoints.runReconciliation.initiate()).unwrap();
  await store.dispatch(adminApi.endpoints.deleteCoupon.initiate(3)).unwrap();
  assert.deepEqual(seen, [
    ['post', '/admin/payments/a%2Fb/refund', { amount_in_paise: 500, reason: 'duplicate' }, undefined],
    ['post', '/admin/coupons/9/status', { is_active: false }, undefined],
    ['get', '/admin/payments/reconciliation', null, { run: true }],
    ['delete', '/admin/coupons/3', null, undefined]
  ]);
});

test('server errors reach the owner with the same text as before', async () => {
  fakeNetwork(() => ({ status: 409, data: { error: 'Washer already has a job at this time' } }));
  const store = makeStore();
  const error = await store.dispatch(adminApi.endpoints.assignStaff.initiate({ booking_id: 1, staff_id: 2 })).unwrap().catch(e => e);
  assert.equal(errorText(error), 'Washer already has a job at this time');
  assert.equal(error.response.status, 409);
});
