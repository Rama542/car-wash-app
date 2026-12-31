import { configureStore, createSlice } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { api } from '../api.js';
import { signOutFirebase } from '../firebase.js';
import { adminApi } from './adminApi.js';

// The admin JWT lives in sessionStorage (cleared when the tab closes) rather than localStorage.
export const TOKEN_KEY = 'clean-ova-admin-token';
const LEGACY_TOKEN_KEY = 'clean-ova-token';

export function tokenExpiry(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return Number(payload.exp) * 1000 || 0;
  } catch { return 0; }
}
const storedToken = () => {
  const token = sessionStorage.getItem(TOKEN_KEY) || '';
  if (token && tokenExpiry(token) <= Date.now()) { sessionStorage.removeItem(TOKEN_KEY); return ''; }
  return token;
};
const applyToken = token => {
  if (token) api.defaults.headers.common.Authorization = `Bearer ${token}`;
  else delete api.defaults.headers.common.Authorization;
};

/* ------------------------------ session ------------------------------ */

const authSlice = createSlice({
  name: 'auth',
  initialState: { token: '' },
  reducers: {
    loggedIn: (state, { payload }) => { state.token = payload; },
    loggedOut: state => { state.token = ''; }
  }
});
export const { loggedIn, loggedOut } = authSlice.actions;

/* ------------------------------ screen ------------------------------ */

const uiSlice = createSlice({
  name: 'ui',
  initialState: { view: 'dashboard', invalidOnly: false, dialog: null },
  reducers: {
    viewChanged: (state, { payload }) => { state.view = payload; },
    invalidOnlyChanged: (state, { payload }) => { state.invalidOnly = Boolean(payload); },
    /** Shows a dialog: { type: 'assign' | 'refund' | 'merge', ...the row it is about }. */
    dialogOpened: (state, { payload }) => { state.dialog = payload; },
    dialogClosed: state => { state.dialog = null; }
  },
  extraReducers: builder => builder.addCase(loggedOut, state => { state.dialog = null; })
});
export const { viewChanged, invalidOnlyChanged, dialogOpened, dialogClosed } = uiSlice.actions;

/* ------------------------------ thunks ------------------------------ */

export const logIn = token => dispatch => {
  sessionStorage.setItem(TOKEN_KEY, token);
  applyToken(token);
  dispatch(loggedIn(token));
};

export const signOut = () => dispatch => {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(LEGACY_TOKEN_KEY);
  applyToken('');
  dispatch(loggedOut());
  dispatch(adminApi.util.resetApiState()); // no owner data stays in memory after sign-out
  signOutFirebase().catch(() => {});
};

/* ------------------------------ store ------------------------------ */

export const makeStore = () => {
  localStorage.removeItem(LEGACY_TOKEN_KEY); // drop tokens stored by older builds
  const token = storedToken();
  applyToken(token);
  const store = configureStore({
    reducer: { auth: authSlice.reducer, ui: uiSlice.reducer, [adminApi.reducerPath]: adminApi.reducer },
    preloadedState: { auth: { token } },
    devTools: import.meta.env.DEV,
    // Dev-only checks: the bookings list holds up to 500 rows, so allow them more time before warning.
    middleware: getDefault => getDefault({ serializableCheck: { warnAfter: 200 }, immutableCheck: { warnAfter: 200 } }).concat(adminApi.middleware)
  });
  setupListeners(store.dispatch);
  // Any 401 from the API (expired token, admin removed from ADMIN_EMAILS) returns to the login screen.
  api.interceptors.response.use(undefined, error => {
    if (error.response?.status === 401 && error.config?.url !== '/auth/firebase') store.dispatch(signOut());
    return Promise.reject(error);
  });
  return store;
};

export const store = makeStore();
