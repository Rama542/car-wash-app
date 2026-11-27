export const normalizePhone = value => {
  const digits = String(value || '').replace(/\D/g, '');
  const phone = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9][0-9]{9}$/.test(phone) ? phone : '';
};

export const normalizeName = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();

export const washerDocId = uid => `w_${String(uid || '').replace(/[^a-zA-Z0-9_-]/g, '')}`;

export const OPEN_JOB_STATUSES = ['assigned', 'in_progress'];

export const isOpenBooking = row => {
  if (!row) return false;
  const state = String(row.booking_state || 'confirmed');
  const job = String(row.job_status || 'assigned');
  if (state === 'cancelled' || job === 'cancelled' || job === 'completed') return false;
  if (OPEN_JOB_STATUSES.includes(job)) return true;
  return state === 'reserved' && (!row.payment_hold_until || new Date(row.payment_hold_until).getTime() > Date.now());
};

export const hasOpenJob = rows => (rows || []).some(isOpenBooking);

export const mapsUrl = row => {
  const lat = row?.latitude ?? row?.customer_lat;
  const lng = row?.longitude ?? row?.customer_lng;
  const hasPoint = lat !== null && lng !== null && lat !== undefined && lng !== undefined &&
    String(lat).trim() !== '' && String(lng).trim() !== '' &&
    Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  const destination = hasPoint ? `${Number(lat)},${Number(lng)}` : encodeURIComponent(String(row?.address || '').trim());
  return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
};
