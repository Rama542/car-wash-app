// Run with: npm test   (node --test, no device needed)
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.__DEV__ = false;
const { api } = await import('../client.js');
const { errorMessage } = await import('../../services/api.js');
const { makeStore } = await import('./index.js');
const { partnerApi } = await import('./partnerApi.js');
const { authForm, MAX_PHOTOS, signedIn, signedOut, work } = await import('./slices.js');

function fakeNetwork(respond) {
  const calls = [];
  api.defaults.adapter = async config => {
    calls.push(config);
    const { status = 200, data } = await respond(config);
    const response = { data, status, statusText: '', headers: {}, config, request: {} };
    if (status >= 400) throw Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response, config });
    return response;
  };
  return calls;
}
const call = (store, endpoint, arg) => store.dispatch(partnerApi.endpoints[endpoint].initiate(arg, { track: false })).unwrap();
const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('signed-in requests carry the washer token; signed-out requests do not', async () => {
  const calls = fakeNetwork(() => ({ data: { success: true } }));
  const store = makeStore();
  await call(store, 'firebaseLogin', 'firebase-id-token-xxxxxxxxxxxx');
  assert.equal(calls[0].headers.Authorization, undefined);
  store.dispatch(signedIn({ token: 'jwt-1', profile: { name: 'Ravi' } }));
  await call(store, 'verifyStartOtp', { bookingId: 7, otp: '1234' });
  assert.equal(calls[1].headers.Authorization, 'Bearer jwt-1');
  assert.deepEqual(JSON.parse(calls[1].data), { booking_id: 7, entered_otp: '1234' });
});

test('job lists are requested per tab, cleaned, and cached', async () => {
  const calls = fakeNetwork(config => ({ data: [{ id: 1, tab: config.params.status }, { no: 'id' }, null] }));
  const store = makeStore();
  store.dispatch(signedIn({ token: 'jwt' }));
  const get = tab => store.dispatch(partnerApi.endpoints.getJobs.initiate(tab, { subscribe: false })).unwrap();
  assert.deepEqual(await get('upcoming'), [{ id: 1, tab: 'upcoming' }]);
  await get('upcoming');
  assert.deepEqual(await get('completed'), [{ id: 1, tab: 'completed' }]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(item => [item.url, item.params.status]), [['/staff/jobs', 'upcoming'], ['/staff/jobs', 'completed']]);
});

test('starting a wash refreshes the job list on screen', async () => {
  const calls = fakeNetwork(config => ({ data: config.url === '/staff/jobs' ? [{ id: 1 }] : { success: true } }));
  const store = makeStore();
  store.dispatch(signedIn({ token: 'jwt' }));
  const subscription = store.dispatch(partnerApi.endpoints.getJobs.initiate('upcoming'));
  await subscription.unwrap();
  await call(store, 'verifyStartOtp', { bookingId: 1, otp: '1234' });
  await tick();
  subscription.unsubscribe();
  assert.equal(calls.filter(item => item.url === '/staff/jobs').length, 2);
});

test('opening a job resumes a started wash at the right photo step', () => {
  const store = makeStore();
  store.dispatch(work.jobOpened({ id: 1, job_status: 'assigned' }));
  assert.equal(store.getState().work.phase, null);
  store.dispatch(work.jobOpened({ id: 2, job_status: 'in_progress', before_photo_count: 2 }));
  assert.equal(store.getState().work.phase, 'before');
  store.dispatch(work.jobOpened({ id: 3, job_status: 'in_progress', before_photo_count: 4 }));
  assert.equal(store.getState().work.phase, 'after');
});

test('photos stop at the server limit', () => {
  const store = makeStore();
  for (let index = 0; index < MAX_PHOTOS + 3; index += 1) store.dispatch(work.photoAdded({ uri: `file://${index}.jpg`, width: 1, height: 1 }));
  assert.equal(store.getState().work.photos.length, MAX_PHOTOS);
});

test('the wash flow: start code, before photos, after photos', () => {
  const store = makeStore();
  store.dispatch(work.jobOpened({ id: 1, job_status: 'assigned' }));
  store.dispatch(work.otpChanged('12a345'));
  assert.equal(store.getState().work.otp, '1234');
  store.dispatch(work.washStarted());
  assert.deepEqual([store.getState().work.phase, store.getState().work.otp], ['before', '']);
  store.dispatch(work.photoAdded({ uri: 'a' }));
  store.dispatch(work.beforePhotosSaved());
  assert.deepEqual([store.getState().work.phase, store.getState().work.photos.length], ['after', 0]);
  store.dispatch(work.jobClosed());
  assert.equal(store.getState().work.job, null);
});

test('signing out clears the session and the open job', () => {
  const store = makeStore();
  store.dispatch(signedIn({ token: 'jwt', profile: { name: 'Ravi' } }));
  store.dispatch(work.jobOpened({ id: 1, job_status: 'assigned' }));
  store.dispatch(work.photoAdded({ uri: 'a' }));
  store.dispatch(signedOut());
  const state = store.getState();
  assert.deepEqual(state.session, { token: '', profile: null });
  assert.equal(state.work.job, null);
  assert.deepEqual(state.work.photos, []);
});

test('the Google registration form prefills, cleans input and resets', () => {
  const store = makeStore();
  store.dispatch(authForm.registrationStarted({ name: 'Ravi Kumar', email: 'ravi@example.com' }));
  store.dispatch(authForm.phoneChanged('+91 98x765-43210'));
  store.dispatch(authForm.fieldChanged({ field: 'token', value: 'hack' }));
  let form = store.getState().authForm;
  assert.deepEqual([form.mode, form.name, form.email], ['register', 'Ravi Kumar', 'ravi@example.com']);
  assert.equal(form.phone, '9876543210');
  assert.equal(form.token, undefined);
  store.dispatch(authForm.backToSignIn());
  assert.equal(store.getState().authForm.mode, 'signin');
  store.dispatch(authForm.registrationStarted({ name: 'Ravi', email: 'ravi@example.com' }));
  store.dispatch(authForm.registered());
  assert.equal(store.getState().authForm.mode, 'signin');
  assert.match(store.getState().authForm.message, /owner must approve/);
});

test('a wrong start code shows the server message', async () => {
  fakeNetwork(() => ({ status: 400, data: { error: 'Incorrect OTP. 2 attempts left.' } }));
  const store = makeStore();
  const error = await call(store, 'verifyStartOtp', { bookingId: 1, otp: '0000' }).catch(e => e);
  assert.equal(errorMessage(error), 'Incorrect OTP. 2 attempts left.');
});

test('deleting the partner account sends an authenticated DELETE /auth/account', async () => {
  const calls = fakeNetwork(() => ({ data: { deleted: true } }));
  const store = makeStore();
  store.dispatch(signedIn({ token: 'jwt-9', profile: { name: 'Ravi' } }));
  await call(store, 'deleteAccount');
  assert.equal(calls[0].method, 'delete');
  assert.equal(calls[0].url, '/auth/account');
  assert.equal(calls[0].headers.Authorization, 'Bearer jwt-9');
});
