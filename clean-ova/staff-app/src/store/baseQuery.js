/**
 * RTK Query base query that sends every request through the app's axios client,
 * so its interceptors (HTML-response guard, 401 session handling) still apply.
 *
 * Errors are stored in Redux, so they are reduced to a plain object. It keeps the
 * fields errorMessage() reads (response.status/data, code, message, isAxiosError,
 * sessionExpired), so existing error handling works on it unchanged.
 */
export const serializeError = error => ({
  message: String(error?.message || ''),
  code: error?.code || null,
  isAxiosError: Boolean(error?.isAxiosError),
  sessionExpired: Boolean(error?.sessionExpired),
  response: error?.response ? { status: error.response.status, data: plainData(error.response.data) } : null
});

const plainData = data => {
  if (data == null || typeof data !== 'object') return data ?? null;
  try { return JSON.parse(JSON.stringify(data)); } catch { return null; }
};

export const axiosBaseQuery = (client, { getHeaders } = {}) => async ({ url, method = 'get', data, params, headers, timeout }, { getState }) => {
  try {
    const result = await client.request({ url, method, data, params, timeout, headers: { ...(getHeaders ? getHeaders(getState()) : {}), ...headers } });
    return { data: result.data };
  } catch (error) {
    return { error: serializeError(error) };
  }
};
