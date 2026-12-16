import axios from 'axios';

export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:5000/api';
export const api = axios.create({ baseURL: API_URL, timeout: 60000, headers: { Accept: 'application/json' } });
export const setToken = t => { if (t) api.defaults.headers.common.Authorization = `Bearer ${t}`; else delete api.defaults.headers.common.Authorization; };

let unauthorizedHandler = null;
/** Called once per 401 from an authenticated request (expired/revoked session). */
export const onUnauthorized = handler => { unauthorizedHandler = handler; };

const looksLikeHtml = data => typeof data === 'string' && /^\s*</.test(data);

api.interceptors.response.use(response => {
  // A captive portal, proxy or misrouted URL can answer 200 with an HTML page; never hand that to screens as data.
  if (looksLikeHtml(response.data)) {
    const error = new Error('Unexpected response from server');
    error.code = 'ERR_BAD_RESPONSE';
    error.config = response.config;
    return Promise.reject(error);
  }
  return response;
}, error => {
  const hadSession = Boolean(error?.config?.headers?.Authorization);
  if (error?.response?.status === 401 && hadSession && unauthorizedHandler) {
    error.sessionExpired = true;
    try { unauthorizedHandler(); } catch {}
  }
  return Promise.reject(error);
});

/** A short message that is safe to show to a customer for any thrown value. */
export const errorMessage = (error, fallback = 'Something went wrong. Please try again.') => {
  const response = error?.response;
  const data = response?.data;
  const serverText = data && typeof data === 'object' && typeof data.error === 'string' ? data.error.slice(0, 300) : '';
  if (response) {
    if (response.status === 401) return serverText || 'Your session has ended. Please sign in again.';
    if (response.status === 429) return serverText || 'Too many attempts. Please wait a minute and try again.';
    // A 5xx with a `code` carries a message written for users (e.g. PAYMENTS_DISABLED); other 5xx text stays hidden.
    if (response.status >= 500) return (__DEV__ || typeof data?.code === 'string') && serverText ? serverText : 'Our server is having trouble right now. Please try again in a minute.';
    return serverText || fallback;
  }
  if (error?.code === 'ERR_BAD_RESPONSE') return 'The server sent an unexpected response. Please try again in a minute.';
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT' || /timeout/i.test(String(error?.message))) return 'The server took too long to respond. It may have been starting up; check your internet connection and try again.';
  if (error?.isAxiosError || /network error/i.test(String(error?.message))) {
    return __DEV__
      ? `Cannot reach the Clean Ova server at ${API_URL}. Start the backend, make sure your phone and computer are on the same Wi-Fi, and check EXPO_PUBLIC_API_URL.`
      : 'Cannot reach Clean Ova. Check your internet connection and try again.';
  }
  return String(error?.message || fallback);
};
