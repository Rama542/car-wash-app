import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import { CalendarCheck, CreditCard, IndianRupee, LogOut, Ticket, Users } from 'lucide-react';
import { signIn, signOutFirebase, describeAuthError } from './firebase';
import './styles.css';

const BRAND = 'Clean Ova';
// The admin JWT lives in sessionStorage (cleared when the tab closes) rather than localStorage.
const TOKEN_KEY = 'clean-ova-admin-token';
const LEGACY_TOKEN_KEY = 'clean-ova-token';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const HEALTH_URL = API_URL.replace(/\/api\/?$/, '') + '/health';
const api = axios.create({ baseURL: API_URL, timeout: 30000 });
const money = paise => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format((Number(paise) || 0) / 100);
const moneyRupees = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(value) || 0);
const errorText = error => error?.response?.data?.error || error?.message || 'Something went wrong';
const when = value => (value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

localStorage.removeItem(LEGACY_TOKEN_KEY); // drop tokens stored by older builds

function tokenExpiry(token) {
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

// Spreadsheet-safe CSV cell: neutralise formula prefixes, then quote.
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Wraps an async action so repeated clicks are ignored until it settles. */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(async fn => {
    if (running.current) return undefined;
    running.current = true; setBusy(true);
    try { return await fn(); } finally { running.current = false; setBusy(false); }
  }, []);
  return [busy, run];
}

function Login({ onLogin }) {
  const [busy, run] = useBusy();
  const go = () => run(async () => {
    try {
      const id = await signIn();
      const { data } = await api.post('/auth/firebase', { firebase_id_token: id, app_role: 'admin' });
      onLogin(data.token);
    } catch (error) {
      alert(describeAuthError(error) || errorText(error));
    }
  });
  return <main className="login"><div className="login-card"><span className="brand">{BRAND}</span><h1>Owner dashboard</h1><p>Live dispatch, pricing, staff, duplicate prevention, and verified UPI payments.</p><button disabled={busy} onClick={go}>{busy ? 'Signing in…' : 'Sign in with Google'}</button></div></main>;
}

const Stat = ({ icon, title, value }) => <article className="stat"><div>{icon}</div><p>{title}</p><strong>{value}</strong></article>;
const Status = ({ value }) => <span className={`badge payment-${String(value || '').toLowerCase().replaceAll(' ', '_')}`}>{String(value || '').replaceAll('_', ' ')}</span>;

function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const key = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="panel-head"><h2>{title}</h2><button className="minor" onClick={onClose} aria-label="Close">Close</button></div>
      {children}
    </div>
  </div>;
}

/* ------------------------------ bookings ------------------------------ */

function Bookings({ rows, invalidOnly, setInvalidOnly, onAssign }) {
  return <section className="panel">
    <div className="panel-head">
      <div><h2>Bookings</h2><p>Review car details and assign active washers.</p></div>
      <div className="actions">
        <button className={`minor${!invalidOnly ? ' selected' : ''}`} onClick={() => setInvalidOnly(false)}>All bookings</button>
        <button className={`minor${invalidOnly ? ' selected' : ''}`} onClick={() => setInvalidOnly(true)}>Check car details</button>
      </div>
    </div>
    <table><thead><tr><th>Code</th><th>When</th><th>Customer</th><th>Vehicle</th><th>Model</th><th>Plate</th><th>Car details</th><th>Payment</th><th>Status</th><th>Staff</th><th /></tr></thead><tbody>
      {rows.map(row => <tr key={row.id}>
        <td>{row.booking_code}</td>
        <td>{String(row.booking_date || '').slice(0, 10)} · {row.time_slot}</td>
        <td>{row.customer_name}</td>
        <td>{String(row.car_type || '').toUpperCase()} / {row.service_type}</td>
        <td>{row.car_model || <span className="danger">Missing</span>}</td>
        <td>{row.registration_plate || <span className="danger">Missing</span>}</td>
        <td>{invalidOnly ? <span className="badge payment-failed">Check</span> : <span className="badge payment-success">OK</span>}</td>
        <td><Status value={row.booking_state === 'confirmed' ? 'paid' : row.booking_state === 'reserved' ? 'awaiting payment' : row.payment_status} /></td>
        <td><Status value={row.job_status} /></td>
        <td>{row.staff_name || 'Unassigned'}</td>
        <td>{row.job_status === 'assigned' && row.booking_state === 'confirmed' && <button className="minor" onClick={() => onAssign(row)}>{row.staff_name ? 'Reassign' : 'Assign'}</button>}</td>
      </tr>)}
    </tbody></table>
    {!rows.length && <p className="empty">{invalidOnly ? 'No bookings with invalid car details.' : 'No bookings yet.'}</p>}
  </section>;
}

function AssignDialog({ booking, staff, onClose, onDone }) {
  const eligible = staff.filter(item => item.status === 'active' && (item.approval_status || 'approved') === 'approved');
  const [staffId, setStaffId] = useState(String(booking.staff_id || eligible[0]?.id || ''));
  const [busy, run] = useBusy();
  const submit = event => {
    event.preventDefault();
    if (!staffId) return;
    run(async () => {
      try { await api.post('/admin/assign-staff', { booking_id: booking.id, staff_id: Number(staffId) }); onDone(); }
      catch (error) { alert(errorText(error)); }
    });
  };
  return <Modal title={`Assign ${booking.booking_code}`} onClose={onClose}>
    <form className="form" onSubmit={submit}>
      <label>Washer<select value={staffId} onChange={event => setStaffId(event.target.value)} required>
        {!eligible.length && <option value="">No approved, active washers</option>}
        {eligible.map(item => <option key={item.id} value={item.id}>{item.name} · {item.open_bookings} open jobs{item.area ? ` · ${item.area}` : ''}</option>)}
      </select></label>
      <div className="form-actions"><button type="submit" className="primary" disabled={busy || !staffId}>{busy ? 'Assigning…' : 'Assign washer'}</button></div>
    </form>
  </Modal>;
}

/* ------------------------------ payments ------------------------------ */

function Payments({ rows, onRefund, onExport, onRefresh }) {
  return <section className="panel"><div className="panel-head"><div><h2>Payments and transactions</h2><p>Only provider-verified payments are collected revenue.</p></div><div className="actions"><button className="minor" onClick={onRefresh}>Refresh</button><button className="minor" onClick={onExport}>CSV export</button></div></div>
    <table><thead><tr><th>Payment</th><th>Booking</th><th>Provider</th><th>Amount</th><th>Status</th><th>Created</th><th /></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
      <td><b>{row.paymentReference}</b><br /><small>{row.merchantTransactionId}</small></td>
      <td>{row.booking?.code}</td><td>{row.provider}</td><td>{money(row.amountInPaise)}</td><td><Status value={row.status} /></td>
      <td>{String(row.verifiedAt || row.expiresAt || '').slice(0, 19)}</td>
      <td>{row.status === 'SUCCESS' && <button className="minor" onClick={() => onRefund(row)}>Refund</button>}</td>
    </tr>)}</tbody></table>{!rows.length && <p className="empty">No payment records yet.</p>}
  </section>;
}

function RefundDialog({ payment, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState((Number(payment.amountInPaise) / 100).toFixed(2));
  const [busy, run] = useBusy();
  const amountPaise = Math.round(Number(amount) * 100);
  const valid = reason.trim().length >= 5 && /^\d+(\.\d{1,2})?$/.test(amount.trim()) && amountPaise >= 1 && amountPaise <= Number(payment.amountInPaise);
  const submit = event => {
    event.preventDefault();
    if (!valid) return;
    if (!confirm(`Refund ${money(amountPaise)} for ${payment.paymentReference}? This cannot be undone.`)) return;
    run(async () => {
      try {
        await api.post(`/admin/payments/${encodeURIComponent(payment.id)}/refund`, { amount_in_paise: amountPaise, reason: reason.trim() });
        alert('Refund request was recorded. It remains pending until the provider completes it.');
        onDone();
      } catch (error) { alert(errorText(error)); }
    });
  };
  return <Modal title={`Refund ${payment.paymentReference}`} onClose={busy ? () => {} : onClose}>
    <form className="form" onSubmit={submit}>
      <label>Amount in rupees (max {money(payment.amountInPaise)})<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} required /></label>
      <label>Reason (at least 5 characters)<input value={reason} maxLength={255} onChange={event => setReason(event.target.value)} required /></label>
      <div className="form-actions"><button type="submit" className="primary" disabled={busy || !valid}>{busy ? 'Submitting…' : 'Request refund'}</button></div>
    </form>
  </Modal>;
}

/* ------------------------------ coupons ------------------------------ */

const COUPON_FILTERS = ['all', 'active', 'scheduled', 'expired', 'exhausted', 'disabled'];
const PAGE_SIZE = 50;
const STATE_BADGE = { active: 'payment-success', scheduled: 'payment-pending', expired: 'payment-expired', exhausted: 'payment-refunded', disabled: 'payment-failed' };

const toLocalInput = value => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = value => (value ? new Date(value).toISOString() : null);
const rupeesToPaise = value => {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return NaN;
  return Math.round(Number(text) * 100);
};
const optionalInt = value => (String(value ?? '').trim() === '' ? null : Number(value));

function couponToForm(row) {
  return {
    code: row?.code || '',
    discount_type: row?.discount_type || 'percentage',
    discount_rupees: row?.discount_value_paise ? String(row.discount_value_paise / 100) : '',
    discount_percent: row?.discount_percent_bps ? String(row.discount_percent_bps / 100) : '10',
    max_discount_rupees: row?.max_discount_paise ? String(row.max_discount_paise / 100) : '',
    min_order_rupees: row?.min_order_paise ? String(row.min_order_paise / 100) : '',
    valid_from: toLocalInput(row?.valid_from),
    valid_until: toLocalInput(row?.valid_until),
    usage_limit: row?.usage_limit ?? '',
    per_user_limit: row?.per_user_limit ?? '',
    first_booking_only: Boolean(row?.first_booking_only),
    applicable_service_type: row?.applicable_service_type || '',
    is_active: row ? Boolean(row.is_active) : true,
    campaign: row?.campaign || '',
    internal_note: row?.internal_note || ''
  };
}

/** Converts the form to an API body; returns { body } or { error }. */
function formToRules(form) {
  const body = {
    discount_type: form.discount_type,
    min_order_paise: rupeesToPaise(form.min_order_rupees) ?? 0,
    valid_from: fromLocalInput(form.valid_from),
    valid_until: fromLocalInput(form.valid_until),
    usage_limit: optionalInt(form.usage_limit),
    per_user_limit: optionalInt(form.per_user_limit),
    first_booking_only: form.first_booking_only,
    applicable_service_type: form.applicable_service_type || null,
    is_active: form.is_active,
    campaign: form.campaign.trim() || null,
    internal_note: form.internal_note.trim() || null
  };
  if (form.discount_type === 'fixed') {
    body.discount_value_paise = rupeesToPaise(form.discount_rupees);
    if (!body.discount_value_paise) return { error: 'Enter a discount amount in rupees (up to 2 decimals).' };
  } else {
    body.discount_percent = Number(form.discount_percent);
    if (!Number.isInteger(body.discount_percent) || body.discount_percent < 1 || body.discount_percent > 100) return { error: 'Percent must be a whole number from 1 to 100.' };
    body.max_discount_paise = rupeesToPaise(form.max_discount_rupees);
    if (Number.isNaN(body.max_discount_paise)) return { error: 'Maximum discount must be in rupees (up to 2 decimals).' };
  }
  if (Number.isNaN(body.min_order_paise)) return { error: 'Minimum order must be in rupees (up to 2 decimals).' };
  for (const key of ['usage_limit', 'per_user_limit']) {
    if (body[key] !== null && (!Number.isInteger(body[key]) || body[key] < 1)) return { error: 'Usage limits must be whole numbers of at least 1, or blank for unlimited.' };
  }
  if (body.valid_from && body.valid_until && new Date(body.valid_until) <= new Date(body.valid_from)) return { error: '"Valid until" must be after "valid from".' };
  return { body };
}

function CouponRuleFields({ form, set }) {
  return <>
    <div className="form-row">
      <label>Discount type<select value={form.discount_type} onChange={event => set('discount_type', event.target.value)}>
        <option value="percentage">Percentage</option><option value="fixed">Fixed amount (₹)</option>
      </select></label>
      {form.discount_type === 'fixed'
        ? <label>Discount (₹)<input inputMode="decimal" value={form.discount_rupees} onChange={event => set('discount_rupees', event.target.value)} required /></label>
        : <>
          <label>Percent (1–100)<input type="number" min="1" max="100" step="1" value={form.discount_percent} onChange={event => set('discount_percent', event.target.value)} required /></label>
          <label>Max discount (₹, optional)<input inputMode="decimal" value={form.max_discount_rupees} onChange={event => set('max_discount_rupees', event.target.value)} placeholder="No cap" /></label>
        </>}
    </div>
    <div className="form-row">
      <label>Minimum order (₹)<input inputMode="decimal" value={form.min_order_rupees} onChange={event => set('min_order_rupees', event.target.value)} placeholder="0" /></label>
      <label>Service<select value={form.applicable_service_type} onChange={event => set('applicable_service_type', event.target.value)}>
        <option value="">Any service</option><option value="normal">Normal wash</option><option value="deep">Deep clean</option>
      </select></label>
    </div>
    <div className="form-row">
      <label>Valid from<input type="datetime-local" value={form.valid_from} onChange={event => set('valid_from', event.target.value)} /></label>
      <label>Valid until<input type="datetime-local" value={form.valid_until} onChange={event => set('valid_until', event.target.value)} /></label>
    </div>
    <div className="form-row">
      <label>Total uses<input type="number" min="1" step="1" value={form.usage_limit} onChange={event => set('usage_limit', event.target.value)} placeholder="Unlimited" /></label>
      <label>Uses per customer<input type="number" min="1" step="1" value={form.per_user_limit} onChange={event => set('per_user_limit', event.target.value)} placeholder="Unlimited" /></label>
    </div>
    <div className="form-row">
      <label>Campaign (optional)<input value={form.campaign} maxLength={80} onChange={event => set('campaign', event.target.value)} /></label>
      <label>Internal note (optional)<input value={form.internal_note} maxLength={255} onChange={event => set('internal_note', event.target.value)} /></label>
    </div>
    <div className="form-row checks">
      <label className="check"><input type="checkbox" checked={form.first_booking_only} onChange={event => set('first_booking_only', event.target.checked)} /> First booking only</label>
      <label className="check"><input type="checkbox" checked={form.is_active} onChange={event => set('is_active', event.target.checked)} /> Active</label>
    </div>
  </>;
}

function CouponDialog({ coupon, onClose, onSaved }) {
  const [form, setForm] = useState(() => couponToForm(coupon));
  const [error, setError] = useState('');
  const [busy, run] = useBusy();
  const [prefix, setPrefix] = useState('CLEAN');
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const used = Number(coupon?.redemptions || 0) > 0;

  const generate = () => run(async () => {
    try {
      const { data } = await api.post('/admin/coupons/generate-code', { prefix: prefix.trim().toUpperCase() || undefined });
      set('code', data.code); setError('');
    } catch (err) { setError(errorText(err)); }
  });

  const submit = event => {
    event.preventDefault();
    const code = form.code.trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,32}$/.test(code)) return setError('Code must be 3–32 characters: letters, digits or -.');
    const { body, error: problem } = formToRules(form);
    if (problem) return setError(problem);
    setError('');
    return run(async () => {
      try {
        if (coupon) await api.patch(`/admin/coupons/${coupon.id}`, { ...body, code });
        else await api.post('/admin/coupons', { ...body, code });
        onSaved();
      } catch (err) { setError(errorText(err)); }
    });
  };

  return <Modal title={coupon ? `Edit ${coupon.code}` : 'Create coupon'} onClose={onClose} wide>
    <form className="form" onSubmit={submit}>
      <div className="form-row">
        <label>Code<input value={form.code} maxLength={32} onChange={event => set('code', event.target.value.toUpperCase())} disabled={used} required placeholder="CLEAN10" /></label>
        {!used && <label>Prefix for generated code<input value={prefix} maxLength={12} onChange={event => setPrefix(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>}
        {!used && <div className="form-button"><button type="button" className="minor" onClick={generate} disabled={busy}>Generate code</button></div>}
      </div>
      {used && <p className="hint">This coupon has been redeemed {coupon.redemptions} time(s), so its code is locked.</p>}
      <CouponRuleFields form={form} set={set} />
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : coupon ? 'Save changes' : 'Create coupon'}</button></div>
    </form>
  </Modal>;
}

function BulkDialog({ onClose, onCreated }) {
  const [form, setForm] = useState(() => ({ ...couponToForm(null), usage_limit: '1', per_user_limit: '1' }));
  const [count, setCount] = useState('50');
  const [prefix, setPrefix] = useState('CLEAN');
  const [length, setLength] = useState('8');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [busy, run] = useBusy();
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const download = () => run(async () => {
    try {
      const response = await api.get('/admin/coupons/export', { params: { batch_id: result.batch_id }, responseType: 'blob' });
      downloadBlob(response.data, `clean-ova-coupons-${result.batch_id.slice(0, 8)}.csv`);
    } catch {
      // Fall back to a client-built CSV of the codes we already have.
      downloadBlob(new Blob([['code', ...result.codes].map(csvCell).join('\r\n')], { type: 'text/csv' }), `clean-ova-coupons-${result.batch_id.slice(0, 8)}.csv`);
    }
  });

  const submit = event => {
    event.preventDefault();
    const total = Number(count);
    if (!Number.isInteger(total) || total < 1 || total > 500) return setError('Generate between 1 and 500 codes at a time.');
    const { body, error: problem } = formToRules(form);
    if (problem) return setError(problem);
    setError('');
    return run(async () => {
      try {
        const { data } = await api.post('/admin/coupons/bulk', { ...body, count: total, prefix: prefix || undefined, length: Number(length) });
        setResult(data); onCreated();
      } catch (err) { setError(errorText(err)); }
    });
  };

  return <Modal title="Bulk generate codes" onClose={onClose} wide>
    {result
      ? <div className="form">
        <p><b>{result.count}</b> codes created (batch <code>{result.batch_id.slice(0, 8)}</code>).</p>
        <textarea readOnly rows={8} value={result.codes.join('\n')} />
        <div className="form-actions"><button className="primary" onClick={download} disabled={busy}>Download CSV</button><button className="minor" onClick={onClose}>Done</button></div>
      </div>
      : <form className="form" onSubmit={submit}>
        <div className="form-row">
          <label>How many (1–500)<input type="number" min="1" max="500" step="1" value={count} onChange={event => setCount(event.target.value)} required /></label>
          <label>Prefix (optional)<input value={prefix} maxLength={12} onChange={event => setPrefix(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
          <label>Random part length<select value={length} onChange={event => setLength(event.target.value)}>{[6, 8, 10, 12].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        </div>
        <p className="hint">Every code gets the same rules. Leave total uses at 1 for single-use codes.</p>
        <CouponRuleFields form={form} set={set} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions"><button type="submit" className="primary" disabled={busy}>{busy ? 'Generating…' : `Generate ${count || ''} codes`}</button></div>
      </form>}
  </Modal>;
}

function RedemptionsDialog({ coupon, onClose }) {
  const [state, setState] = useState({ items: [], total: 0, offset: 0, loading: true, error: '' });
  const load = useCallback(async offset => {
    setState(current => ({ ...current, loading: true }));
    try {
      const { data } = await api.get(`/admin/coupons/${coupon.id}/redemptions`, { params: { limit: 50, offset } });
      setState({ items: data.items, total: data.total, offset, loading: false, error: '' });
    } catch (error) { setState(current => ({ ...current, loading: false, error: errorText(error) })); }
  }, [coupon.id]);
  useEffect(() => { load(0); }, [load]);
  return <Modal title={`Usage of ${coupon.code}`} onClose={onClose} wide>
    <section className="stats compact">
      <Stat icon={<Ticket />} title="Redemptions" value={coupon.redemptions} />
      <Stat icon={<IndianRupee />} title="Discount given" value={money(coupon.total_discount_paise)} />
      <Stat icon={<CalendarCheck />} title="Remaining uses" value={coupon.remaining_uses ?? 'Unlimited'} />
    </section>
    {state.error && <p className="form-error">{state.error}</p>}
    <table><thead><tr><th>Date</th><th>Customer</th><th>Booking</th><th>Payment</th><th>Paid</th><th>Discount</th></tr></thead><tbody>
      {state.items.map(row => <tr key={row.id}><td>{when(row.redeemed_at)}</td><td>{row.customer_phone || '—'}</td><td>{row.booking_code || '—'}</td><td>{row.payment_reference}</td><td>{money(row.amount_in_paise)}</td><td>{money(row.discount_paise)}</td></tr>)}
    </tbody></table>
    {!state.loading && !state.items.length && <p className="empty">Not redeemed yet.</p>}
    <Pager total={state.total} offset={state.offset} limit={50} onPage={load} />
  </Modal>;
}

function Pager({ total, offset, limit, onPage }) {
  if (total <= limit) return null;
  return <div className="pager">
    <button className="minor" disabled={offset === 0} onClick={() => onPage(Math.max(offset - limit, 0))}>Previous</button>
    <span>{offset + 1}–{Math.min(offset + limit, total)} of {total}</span>
    <button className="minor" disabled={offset + limit >= total} onClick={() => onPage(offset + limit)}>Next</button>
  </div>;
}

const discountLabel = row => (row.discount_type === 'fixed'
  ? money(row.discount_value_paise)
  : `${Number(row.discount_percent_bps) / 100}%${row.max_discount_paise ? ` (max ${money(row.max_discount_paise)})` : ''}`);

function Coupons() {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [busy, run] = useBusy();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: result } = await api.get('/admin/coupons', { params: { envelope: 1, status: filter, q: query || undefined, limit: PAGE_SIZE, offset } });
      setData(result);
    } catch (error) { if (error.response?.status !== 401) alert(errorText(error)); }
    finally { setLoading(false); }
  }, [filter, query, offset]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 300); return () => clearTimeout(timer); }, [search]);

  const act = (fn, confirmText) => run(async () => {
    if (confirmText && !confirm(confirmText)) return;
    try { await fn(); await load(); } catch (error) { alert(errorText(error)); }
  });
  const toggle = row => act(() => api.post(`/admin/coupons/${row.id}/status`, { is_active: !row.is_active }), row.is_active ? `Disable ${row.code}? Customers will not be able to use it.` : null);
  const expire = row => act(() => api.post(`/admin/coupons/${row.id}/expire`, {}), `Expire ${row.code} now? This sets its end date to now.`);
  const remove = row => act(() => api.delete(`/admin/coupons/${row.id}`), `Delete ${row.code} permanently? It has never been used.`);
  const exportCsv = () => run(async () => {
    try {
      const response = await api.get('/admin/coupons/export', { params: { status: filter }, responseType: 'blob' });
      downloadBlob(response.data, `clean-ova-coupons-${filter}.csv`);
    } catch (error) { alert(errorText(error)); }
  });
  const closeDialog = () => setDialog(null);
  const saved = () => { setDialog(null); load(); };

  return <section className="panel">
    <div className="panel-head">
      <div><h2>Coupons</h2><p>Discounts are calculated and redeemed on the server after a verified payment.</p></div>
      <div className="actions">
        <button className="minor" onClick={exportCsv} disabled={busy}>CSV export</button>
        <button className="minor" onClick={() => setDialog({ type: 'bulk' })}>Bulk generate</button>
        <button className="minor selected" onClick={() => setDialog({ type: 'edit', coupon: null })}>Create coupon</button>
      </div>
    </div>
    <div className="toolbar">
      <div className="filters">{COUPON_FILTERS.map(item => <button key={item} className={`minor${filter === item ? ' selected' : ''}`} onClick={() => { setFilter(item); setOffset(0); }}>{item}</button>)}</div>
      <input className="search" type="search" placeholder="Search code or campaign" value={search} maxLength={64} onChange={event => setSearch(event.target.value)} />
    </div>
    <table><thead><tr><th>Code</th><th>State</th><th>Discount</th><th>Min order</th><th>Valid</th><th>Used</th><th>Discount given</th><th>Last used</th><th /></tr></thead><tbody>
      {data.items.map(row => <tr key={row.id}>
        <td><b>{row.code}</b>{row.campaign && <><br /><small>{row.campaign}</small></>}{row.first_booking_only ? <><br /><small>First booking only</small></> : null}</td>
        <td><span className={`badge ${STATE_BADGE[row.state] || ''}`}>{row.state}</span></td>
        <td>{discountLabel(row)}{row.applicable_service_type && <><br /><small>{row.applicable_service_type} only</small></>}</td>
        <td>{money(row.min_order_paise)}</td>
        <td><small>{row.valid_from ? when(row.valid_from) : 'Any time'}<br />→ {row.valid_until ? when(row.valid_until) : 'No end'}</small></td>
        <td>{row.redemptions} / {row.usage_limit ?? '∞'}<br /><small>{row.per_user_limit ? `${row.per_user_limit} per customer` : 'No per-customer limit'}</small></td>
        <td>{money(row.total_discount_paise)}</td>
        <td>{when(row.last_used_at)}</td>
        <td className="row-actions">
          <button className="minor" onClick={() => setDialog({ type: 'edit', coupon: row })}>Edit</button>
          <button className="minor" disabled={busy} onClick={() => toggle(row)}>{row.is_active ? 'Disable' : 'Enable'}</button>
          {row.state !== 'expired' && <button className="minor" disabled={busy} onClick={() => expire(row)}>Expire now</button>}
          <button className="minor" onClick={() => setDialog({ type: 'usage', coupon: row })}>Usage</button>
          {row.redemptions === 0 && <button className="minor danger" disabled={busy} onClick={() => remove(row)}>Delete</button>}
        </td>
      </tr>)}
    </tbody></table>
    {!loading && !data.items.length && <p className="empty">{filter === 'all' && !query ? 'Create a coupon to offer a server-verified discount.' : 'No coupons match this filter.'}</p>}
    <Pager total={data.total} offset={offset} limit={PAGE_SIZE} onPage={setOffset} />
    {dialog?.type === 'edit' && <CouponDialog coupon={dialog.coupon} onClose={closeDialog} onSaved={saved} />}
    {dialog?.type === 'bulk' && <BulkDialog onClose={closeDialog} onCreated={load} />}
    {dialog?.type === 'usage' && <RedemptionsDialog coupon={dialog.coupon} onClose={closeDialog} />}
  </section>;
}

/* ------------------------------ staff / pricing ------------------------------ */

function Staff({ rows, duplicates, onApprove, onPause, onReserve, onMerge, busy }) {
  return <>
    <section className="panel"><div className="panel-head"><div><h2>Washer accounts</h2><p>Approve new registrations and stop duplicate accounts before assigning jobs.</p></div><button className="minor" disabled={busy} onClick={onReserve}>Reserve existing numbers</button></div>
      <table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Area</th><th>Approval</th><th>Open jobs</th><th>Completed</th><th /></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <td><b>{row.name}</b></td><td>{row.reserved_phone || row.phone || '—'}</td><td>{row.email || '—'}</td><td>{row.area || '—'}</td>
        <td><Status value={row.approval_status || row.status} /></td><td>{row.open_bookings}</td><td>{row.completed_bookings}</td>
        <td>{row.approval_status === 'merged' ? 'Merged' : row.status === 'active'
          ? <button className="minor" disabled={busy} onClick={() => onPause(row)}>Pause</button>
          : <button className="minor" disabled={busy} onClick={() => onApprove(row)}>Approve</button>}</td>
      </tr>)}</tbody></table>{!rows.length && <p className="empty">No washer registrations yet.</p>}
    </section>
    <section className="panel"><div className="panel-head"><div><h2>Possible duplicates</h2><p>Completed jobs stay with the account you choose as the keeper.</p></div></div>
      {duplicates.map(group => <div key={group.key} className="dup-group">
        <div className="dup-head">
          <div><b>{group.type}</b> · {group.key} · {group.members.length} accounts {group.reserved ? ' · number reserved' : ''}</div>
          <button className="minor" disabled={!group.mergeable || busy} onClick={() => onMerge(group)}>Merge</button>
        </div>
        {group.members.map(member => <div key={member.id} className="dup-member">
          #{member.id} {member.name} · {member.phone || 'no phone'} · {member.email || 'no email'} · {member.status} · {member.open_bookings} open jobs
        </div>)}
        {!group.mergeable && <p className="danger small">Finish or cancel open jobs before merging.</p>}
      </div>)}
      {!duplicates.length && <p className="empty">No duplicate mobile numbers or names found.</p>}
    </section>
  </>;
}

function MergeDialog({ group, onClose, onDone }) {
  const [keeper, setKeeper] = useState(String(group.members[0]?.id || ''));
  const [duplicate, setDuplicate] = useState(String(group.members[1]?.id || ''));
  const [note, setNote] = useState('');
  const [busy, run] = useBusy();
  const submit = event => {
    event.preventDefault();
    if (!keeper || !duplicate || keeper === duplicate) return alert('Choose two different accounts.');
    return run(async () => {
      try {
        const { data } = await api.post('/admin/staff/merge', { source_id: Number(duplicate), target_id: Number(keeper), note: note.trim() || undefined });
        alert(`Merged #${duplicate} into #${keeper}. ${data.bookingsMoved} booking(s) moved.`);
        onDone();
      } catch (error) { alert(errorText(error)); }
    });
  };
  const options = group.members.map(item => <option key={item.id} value={item.id}>#{item.id} {item.name} ({item.phone || 'no phone'}, {item.open_bookings} open jobs)</option>);
  return <Modal title="Merge washer accounts" onClose={onClose}>
    <form className="form" onSubmit={submit}>
      <label>Keep this account (keeps completed history)<select value={keeper} onChange={event => setKeeper(event.target.value)}>{options}</select></label>
      <label>Merge this duplicate into it<select value={duplicate} onChange={event => setDuplicate(event.target.value)}>{options}</select></label>
      <label>Note (optional)<input value={note} maxLength={255} onChange={event => setNote(event.target.value)} /></label>
      <div className="form-actions"><button type="submit" className="primary" disabled={busy || keeper === duplicate}>{busy ? 'Merging…' : 'Merge accounts'}</button></div>
    </form>
  </Modal>;
}

function Pricing({ rows, onEdit }) {
  return <section className="panel"><h2>Pricing</h2><table><thead><tr><th>Vehicle</th><th>Package</th><th>Price</th><th /></tr></thead><tbody>{rows.map(row => <tr key={`${row.car_type}-${row.service_type}`}>
    <td>{row.car_type}</td><td>{row.service_type}</td><td>{moneyRupees(row.price)}</td><td><button className="minor" onClick={() => onEdit(row)}>Edit</button></td>
  </tr>)}</tbody></table></section>;
}

/* ------------------------------ app ------------------------------ */

function App() {
  const [token, setToken] = useState(storedToken);
  const [bookings, setBookings] = useState([]);
  const [invalidBookings, setInvalidBookings] = useState([]);
  const [staff, setStaff] = useState([]);
  const [duplicates, setDuplicates] = useState([]);
  const [pricing, setPricing] = useState([]);
  const [payments, setPayments] = useState([]);
  const [summary, setSummary] = useState({});
  const [health, setHealth] = useState(null);
  const [view, setView] = useState('dashboard');
  const [invalidOnly, setInvalidOnly] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [busy, run] = useBusy();

  const signOut = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    delete api.defaults.headers.common.Authorization;
    setToken('');
    setDialog(null);
    signOutFirebase().catch(() => {});
  }, []);

  // Any 401 from the API (expired token, admin removed from ADMIN_EMAILS) returns to the login screen.
  useEffect(() => {
    const id = api.interceptors.response.use(undefined, error => {
      if (error.response?.status === 401 && error.config?.url !== '/auth/firebase') signOut();
      return Promise.reject(error);
    });
    return () => api.interceptors.response.eject(id);
  }, [signOut]);

  // Sign out when the token expires even if the tab is idle.
  useEffect(() => {
    if (!token) return undefined;
    const ms = tokenExpiry(token) - Date.now();
    if (ms <= 0) { signOut(); return undefined; }
    const timer = setTimeout(signOut, Math.min(ms, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [token, signOut]);

  const load = useCallback(async () => {
    const [bookingResult, invalidResult, staffResult, duplicateResult, pricingResult, paymentResult, summaryResult, healthResult] = await Promise.all([
      api.get('/admin/bookings?limit=500'), api.get('/admin/bookings?car_details=invalid&limit=500'), api.get('/admin/staff'),
      api.get('/admin/staff/duplicates'), api.get('/get-pricing'), api.get('/admin/payments'),
      api.get('/admin/payments/summary'), axios.get(HEALTH_URL).catch(() => ({ data: null }))
    ]);
    setBookings(bookingResult.data); setInvalidBookings(invalidResult.data); setStaff(staffResult.data);
    setDuplicates(duplicateResult.data); setPricing(pricingResult.data); setPayments(paymentResult.data);
    setSummary(summaryResult.data); setHealth(healthResult.data);
  }, []);
  const reload = useCallback(() => load().catch(error => { if (error.response?.status !== 401) alert(errorText(error)); }), [load]);

  useEffect(() => {
    if (!token) return;
    api.defaults.headers.common.Authorization = `Bearer ${token}`;
    reload();
  }, [token, reload]);

  const login = newToken => { sessionStorage.setItem(TOKEN_KEY, newToken); setToken(newToken); };

  const setStaffStatus = (row, status) => run(async () => {
    try { await api.post('/admin/staff/status', { staff_id: row.id, status }); await load(); }
    catch (error) { alert(errorText(error)); }
  });

  const reserve = () => run(async () => {
    try {
      const { data } = await api.post('/admin/staff/reserve-phones', {});
      alert(`${data.reserved} existing numbers reserved across ${data.groups} groups.${data.conflicts?.length ? ` Conflicts: ${data.conflicts.map(item => item.phone).join(', ')}` : ''}`);
      await load();
    } catch (error) { alert(errorText(error)); }
  });

  const rate = price => run(async () => {
    const value = prompt(`New price in rupees for ${price.car_type} ${price.service_type}`, price.price);
    if (value === null || value.trim() === '') return;
    if (!/^\d+(\.\d{1,2})?$/.test(value.trim()) || Number(value) < 1) { alert('Enter a price in rupees, e.g. 499 or 499.50.'); return; }
    try { await api.post('/admin/pricing', { car_type: price.car_type, service_type: price.service_type, price: Number(value) }); await load(); }
    catch (error) { alert(errorText(error)); }
  });

  const exportPayments = () => run(async () => {
    try {
      const response = await api.get('/admin/payments/export', { responseType: 'blob' });
      downloadBlob(response.data, 'clean-ova-payments.csv');
    } catch (error) { alert(errorText(error)); }
  });

  const runReconciliation = () => run(async () => {
    try { await api.get('/admin/payments/reconciliation?run=true'); alert('Reconciliation completed for the current safe batch.'); await load(); }
    catch (error) { alert(errorText(error)); }
  });

  if (!token) return <Login onLogin={login} />;

  const nav = ['dashboard', 'bookings', 'payments', 'coupons', 'staff', 'pricing'];
  const rows = invalidOnly ? invalidBookings : bookings;
  const closeDialog = () => setDialog(null);
  const dialogDone = () => { setDialog(null); reload(); };
  const assign = booking => setDialog({ type: 'assign', booking });
  return <div className="shell">
    <aside><span className="brand">{BRAND}</span>{nav.map(item => <button className={view === item ? 'active' : ''} onClick={() => setView(item)} key={item}>{item}</button>)}
      <button className="logout" onClick={signOut}><LogOut size={16} /> Sign out</button>
    </aside>
    <main>
      <header><div><h1>{view[0].toUpperCase() + view.slice(1)}</h1><p>Manage dispatch, car details, washer accounts and verified UPI records.</p></div>
        <div className="actions">
          {health && <span className={`badge ${health.sampleDataEnabled ? 'payment-pending' : 'payment-success'}`}>{health.sampleDataEnabled ? 'Sample data mode' : 'Live Firebase mode'}</span>}
          {view === 'payments' && <button className="minor" disabled={busy} onClick={runReconciliation}>Run safe reconciliation</button>}
        </div>
      </header>
      {health?.sampleDataEnabled && <p className="danger">Live mode is off. Enable LIVE_MODE on the API to prevent sample data from loading.</p>}
      {view === 'dashboard' && <>
        <section className="stats"><Stat icon={<CalendarCheck />} title="Bookings" value={bookings.length} /><Stat icon={<Users />} title="Active staff" value={staff.filter(item => item.status === 'active').length} /><Stat icon={<IndianRupee />} title="Verified collections" value={money(summary.collected_paise)} /><Stat icon={<CreditCard />} title="Successful payments" value={summary.successful_transactions || 0} /><Stat icon={<Ticket />} title="Today" value={money(summary.daily_collected_paise)} /><Stat icon={<IndianRupee />} title="Net revenue" value={money(summary.net_revenue_paise)} /></section>
        <Bookings rows={bookings.slice(0, 8)} invalidOnly={false} setInvalidOnly={value => { setInvalidOnly(value); setView('bookings'); }} onAssign={assign} />
      </>}
      {view === 'bookings' && <Bookings rows={rows} invalidOnly={invalidOnly} setInvalidOnly={setInvalidOnly} onAssign={assign} />}
      {view === 'payments' && <><section className="stats"><Stat icon={<IndianRupee />} title="Monthly collections" value={money(summary.monthly_collected_paise)} /><Stat icon={<CreditCard />} title="Pending verification" value={summary.pending_transactions || 0} /><Stat icon={<IndianRupee />} title="Refunds" value={money(summary.refunds_paise)} /></section><Payments rows={payments} onRefund={payment => setDialog({ type: 'refund', payment })} onExport={exportPayments} onRefresh={reload} /></>}
      {view === 'coupons' && <Coupons />}
      {view === 'staff' && <Staff rows={staff} duplicates={duplicates} busy={busy} onApprove={row => setStaffStatus(row, 'active')} onPause={row => setStaffStatus(row, 'inactive')} onReserve={reserve} onMerge={group => setDialog({ type: 'merge', group })} />}
      {view === 'pricing' && <Pricing rows={pricing} onEdit={rate} />}
    </main>
    {dialog?.type === 'assign' && <AssignDialog booking={dialog.booking} staff={staff} onClose={closeDialog} onDone={dialogDone} />}
    {dialog?.type === 'refund' && <RefundDialog payment={dialog.payment} onClose={closeDialog} onDone={dialogDone} />}
    {dialog?.type === 'merge' && <MergeDialog group={dialog.group} onClose={closeDialog} onDone={dialogDone} />}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
