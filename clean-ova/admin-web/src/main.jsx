import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import { CalendarCheck, CreditCard, IndianRupee, LogOut, Ticket, Users } from 'lucide-react';
import { signIn, describeAuthError } from './firebase';
import './styles.css';

const BRAND = 'Clean Ova';
const TOKEN_KEY = 'clean-ova-token';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const HEALTH_URL = API_URL.replace(/\/api\/?$/, '') + '/health';
const api = axios.create({ baseURL: API_URL, timeout: 30000 });
const money = paise => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format((Number(paise) || 0) / 100);

function Login({ onLogin }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    try {
      setBusy(true);
      const id = await signIn();
      const { data } = await api.post('/auth/firebase', { firebase_id_token: id, app_role: 'admin' });
      onLogin(data.token);
    } catch (error) {
      alert(describeAuthError(error) || error.response?.data?.error || error.message);
    } finally { setBusy(false); }
  };
  return <main className="login"><div className="login-card"><span className="brand">{BRAND}</span><h1>Owner dashboard</h1><p>Live dispatch, pricing, staff, duplicate prevention, and verified UPI payments.</p><button disabled={busy} onClick={go}>{busy ? 'Signing in…' : 'Sign in with Google'}</button></div></main>;
}

const Stat = ({ icon, title, value }) => <article className="stat"><div>{icon}</div><p>{title}</p><strong>{value}</strong></article>;
const Status = ({ value }) => <span className={`badge payment-${String(value || '').toLowerCase()}`}>{String(value || '').replaceAll('_', ' ')}</span>;

function Bookings({ rows, invalidOnly, setInvalidOnly, onAssign }) {
  return <section className="panel">
    <div className="panel-head">
      <div><h2>Bookings</h2><p>Review car details and assign active washers.</p></div>
      <div className="actions">
        <button className="minor" style={!invalidOnly ? { background: '#11a683', color: '#fff' } : null} onClick={() => setInvalidOnly(false)}>All bookings</button>
        <button className="minor" style={invalidOnly ? { background: '#11a683', color: '#fff' } : null} onClick={() => setInvalidOnly(true)}>Check car details</button>
      </div>
    </div>
    <table><thead><tr><th>Code</th><th>When</th><th>Customer</th><th>Vehicle</th><th>Model</th><th>Plate</th><th>Car details</th><th>Status</th><th>Staff</th><th /></tr></thead><tbody>
      {rows.map(row => <tr key={row.id}>
        <td>{row.booking_code}</td>
        <td>{row.booking_date?.slice(0, 10)} · {row.time_slot}</td>
        <td>{row.customer_name}</td>
        <td>{String(row.car_type || '').toUpperCase()} / {row.service_type}</td>
        <td>{row.car_model || <span style={{ color: '#b42318' }}>Missing</span>}</td>
        <td>{row.registration_plate || <span style={{ color: '#b42318' }}>Missing</span>}</td>
        <td>{row.car_details === 'invalid' ? <span className="badge payment-failed">Check</span> : <span className="badge payment-success">OK</span>}</td>
        <td><Status value={row.job_status} /></td>
        <td>{row.staff_name || 'Unassigned'}</td>
        <td>{row.job_status === 'assigned' && <button className="minor" onClick={() => onAssign(row)}>Assign</button>}</td>
      </tr>)}
    </tbody></table>
    {!rows.length && <p className="empty">{invalidOnly ? 'No bookings with invalid car details.' : 'No bookings yet.'}</p>}
  </section>;
}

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

function Coupons({ rows, onCreate, onEdit }) {
  return <section className="panel"><div className="panel-head"><div><h2>Coupons</h2><p>Discounts are calculated and redeemed on the server after a verified payment.</p></div><button className="minor" onClick={onCreate}>Create coupon</button></div>
    <table><thead><tr><th>Code</th><th>Discount</th><th>Minimum order</th><th>Usage</th><th>Active</th><th /></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
      <td><b>{row.code}</b></td>
      <td>{row.discount_type === 'fixed' ? money(row.discount_value_paise) : `${Number(row.discount_percent_bps) / 100}%`}</td>
      <td>{money(row.min_order_paise)}</td>
      <td>{row.usage_limit ?? 'Unlimited'} / customer {row.per_user_limit ?? 'Unlimited'}</td>
      <td><Status value={row.is_active ? 'active' : 'inactive'} /></td>
      <td><button className="minor" onClick={() => onEdit(row)}>Edit</button></td>
    </tr>)}</tbody></table>{!rows.length && <p className="empty">Create a coupon to offer a server-verified discount.</p>}
  </section>;
}

function Staff({ rows, duplicates, onApprove, onPause, onReserve, onMerge }) {
  return <>
    <section className="panel"><div className="panel-head"><div><h2>Washer accounts</h2><p>Approve new registrations and stop duplicate accounts before assigning jobs.</p></div><button className="minor" onClick={onReserve}>Reserve existing numbers</button></div>
      <table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Area</th><th>Approval</th><th>Open jobs</th><th>Completed</th><th /></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <td><b>{row.name}</b></td><td>{row.reserved_phone || row.phone || '—'}</td><td>{row.email || '—'}</td><td>{row.area || '—'}</td>
        <td><Status value={row.approval_status || row.status} /></td><td>{row.open_bookings}</td><td>{row.completed_bookings}</td>
        <td>{row.approval_status === 'merged' ? 'Merged' : row.status === 'active'
          ? <button className="minor" onClick={() => onPause(row)}>Pause</button>
          : <button className="minor" onClick={() => onApprove(row)}>Approve</button>}</td>
      </tr>)}</tbody></table>{!rows.length && <p className="empty">No washer registrations yet.</p>}
    </section>
    <section className="panel"><div className="panel-head"><div><h2>Possible duplicates</h2><p>Completed jobs stay with the account you choose as the keeper.</p></div></div>
      {duplicates.map(group => <div key={group.key} style={{ borderTop: '1px solid #eef4f1', padding: '14px 0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <div><b>{group.type}</b> · {group.key} · {group.members.length} accounts {group.reserved ? ' · number reserved' : ''}</div>
          <button className="minor" disabled={!group.mergeable} onClick={() => onMerge(group)}>Merge</button>
        </div>
        {group.members.map(member => <div key={member.id} style={{ color: '#6d817b', fontSize: 13, marginTop: 6 }}>
          #{member.id} {member.name} · {member.phone || 'no phone'} · {member.email || 'no email'} · {member.status} · {member.open_bookings} open jobs
        </div>)}
        {!group.mergeable && <p style={{ color: '#b42318', fontSize: 13, marginTop: 8 }}>Finish or cancel open jobs before merging.</p>}
      </div>)}
      {!duplicates.length && <p className="empty">No duplicate mobile numbers or names found.</p>}
    </section>
  </>;
}

function Pricing({ rows, onEdit }) {
  return <section className="panel"><h2>Pricing</h2><table><thead><tr><th>Vehicle</th><th>Package</th><th>Price</th><th /></tr></thead><tbody>{rows.map(row => <tr key={`${row.car_type}-${row.service_type}`}>
    <td>{row.car_type}</td><td>{row.service_type}</td><td>{moneyRupees(row.price)}</td><td><button className="minor" onClick={() => onEdit(row)}>Edit</button></td>
  </tr>)}</tbody></table></section>;
}

const moneyRupees = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(value) || 0);

function App() {
  const [token, setToken] = useState(localStorage.getItem(TOKEN_KEY) || '');
  const [bookings, setBookings] = useState([]);
  const [invalidBookings, setInvalidBookings] = useState([]);
  const [staff, setStaff] = useState([]);
  const [duplicates, setDuplicates] = useState([]);
  const [pricing, setPricing] = useState([]);
  const [payments, setPayments] = useState([]);
  const [summary, setSummary] = useState({});
  const [coupons, setCoupons] = useState([]);
  const [health, setHealth] = useState(null);
  const [view, setView] = useState('dashboard');
  const [invalidOnly, setInvalidOnly] = useState(false);

  const load = async () => {
    const [bookingResult, invalidResult, staffResult, duplicateResult, pricingResult, paymentResult, summaryResult, couponResult, healthResult] = await Promise.all([
      api.get('/admin/bookings?limit=500'), api.get('/admin/bookings?car_details=invalid&limit=500'), api.get('/admin/staff'),
      api.get('/admin/staff/duplicates'), api.get('/get-pricing'), api.get('/admin/payments'),
      api.get('/admin/payments/summary'), api.get('/admin/coupons'), axios.get(HEALTH_URL)
    ]);
    setBookings(bookingResult.data); setInvalidBookings(invalidResult.data); setStaff(staffResult.data);
    setDuplicates(duplicateResult.data); setPricing(pricingResult.data); setPayments(paymentResult.data);
    setSummary(summaryResult.data); setCoupons(couponResult.data); setHealth(healthResult.data);
  };

  useEffect(() => {
    if (!token) return;
    api.defaults.headers.common.Authorization = `Bearer ${token}`;
    load().catch(error => {
      if (error.response?.status === 401) { localStorage.removeItem(TOKEN_KEY); setToken(''); return; }
      alert(error.response?.data?.error || error.message);
    });
  }, [token]);

  const login = newToken => { localStorage.setItem(TOKEN_KEY, newToken); setToken(newToken); };
  const signOut = () => { localStorage.removeItem(TOKEN_KEY); setToken(''); };

  const assign = async booking => {
    const choices = staff.filter(item => item.status === 'active').map(item => `${item.id}: ${item.name}`).join('\n');
    const staffId = prompt(`Washer ID for ${booking.booking_code}:\n${choices}`);
    if (!staffId) return;
    try { await api.post('/admin/assign-staff', { booking_id: booking.id, staff_id: Number(staffId) }); await load(); }
    catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const setStaffStatus = async (row, status) => {
    try { await api.post('/admin/staff/status', { staff_id: row.id, status }); await load(); }
    catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const reserve = async () => {
    try {
      const { data } = await api.post('/admin/staff/reserve-phones');
      alert(`${data.reserved} existing numbers reserved across ${data.groups} groups.${data.conflicts?.length ? ` Conflicts: ${data.conflicts.map(item => item.phone).join(', ')}` : ''}`);
      await load();
    } catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const merge = async group => {
    const list = group.members.map(item => `#${item.id} ${item.name} (${item.phone || 'no phone'}, ${item.open_bookings} open jobs)`).join('\n');
    const keeper = Number(prompt(`Which account should keep completed history?\n${list}`));
    const duplicate = Number(prompt('Which duplicate account should be merged into that keeper?'));
    if (!keeper || !duplicate || keeper === duplicate) return alert('Choose two different accounts.');
    const note = prompt('Merge note (optional)') || '';
    try {
      const { data } = await api.post('/admin/staff/merge', { source_id: duplicate, target_id: keeper, note });
      alert(`Merged #${duplicate} into #${keeper}. ${data.bookingsMoved} booking(s) moved.`);
      await load();
    } catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const rate = async price => {
    const value = prompt(`New price for ${price.car_type} ${price.service_type}`, price.price);
    if (!value) return;
    try { await api.post('/admin/pricing', { ...price, price: Number(value) }); await load(); }
    catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const refund = async payment => {
    const reason = prompt(`Refund reason for ${payment.paymentReference}:`);
    if (!reason) return;
    const rawAmount = prompt(`Refund amount in rupees (maximum ${money(payment.amountInPaise)})`, (payment.amountInPaise / 100).toFixed(2));
    if (!rawAmount) return;
    try {
      await api.post(`/admin/payments/${payment.id}/refund`, { amount_in_paise: Math.round(Number(rawAmount) * 100), reason });
      alert('Refund request was recorded. It remains pending until the approved provider completes it.');
      await load();
    } catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const saveCoupon = async existing => {
    const code = prompt('Coupon code', existing?.code || 'CLEAN10');
    if (!code) return;
    const type = prompt('Discount type: fixed or percentage', existing?.discount_type || 'percentage');
    if (!['fixed', 'percentage'].includes(type)) return alert('Use fixed or percentage.');
    const amount = prompt(type === 'fixed' ? 'Discount in rupees' : 'Discount percentage', existing ? (type === 'fixed' ? existing.discount_value_paise / 100 : existing.discount_percent_bps / 100) : '10');
    if (!amount) return;
    const minimum = prompt('Minimum order in rupees', existing?.min_order_paise ? existing.min_order_paise / 100 : '0');
    const payload = {
      code, discount_type: type,
      discount_value_paise: type === 'fixed' ? Math.round(Number(amount) * 100) : null,
      discount_percent_bps: type === 'percentage' ? Math.round(Number(amount) * 100) : null,
      min_order_paise: Math.round(Number(minimum || 0) * 100), is_active: existing?.is_active ?? true,
      usage_limit: existing?.usage_limit ?? null, per_user_limit: existing?.per_user_limit ?? null,
      max_discount_paise: existing?.max_discount_paise ?? null, first_booking_only: Boolean(existing?.first_booking_only),
      applicable_service_type: existing?.applicable_service_type ?? null, valid_from: existing?.valid_from ?? null, valid_until: existing?.valid_until ?? null
    };
    try { existing ? await api.patch(`/admin/coupons/${existing.id}`, payload) : await api.post('/admin/coupons', payload); await load(); }
    catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const exportPayments = async () => {
    try {
      const response = await api.get('/admin/payments/export', { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'clean-ova-payments.csv'; anchor.click(); URL.revokeObjectURL(url);
    } catch (error) { alert(error.response?.data?.error || error.message); }
  };

  const runReconciliation = async () => {
    try { await api.get('/admin/payments/reconciliation?run=true'); alert('Reconciliation completed for the current safe batch.'); await load(); }
    catch (error) { alert(error.response?.data?.error || error.message); }
  };

  if (!token) return <Login onLogin={login} />;

  const nav = ['dashboard', 'bookings', 'payments', 'coupons', 'staff', 'pricing'];
  const rows = invalidOnly ? invalidBookings : bookings;
  return <div className="shell">
    <aside><span className="brand">{BRAND}</span>{nav.map(item => <button className={view === item ? 'active' : ''} onClick={() => setView(item)} key={item}>{item}</button>)}
      <button className="logout" onClick={signOut}><LogOut size={16} /> Sign out</button>
    </aside>
    <main>
      <header><div><h1>{view[0].toUpperCase() + view.slice(1)}</h1><p>Manage dispatch, car details, washer accounts and verified UPI records.</p></div>
        <div className="actions">
          {health && <span className={`badge ${health.sampleDataEnabled ? 'payment-pending' : 'payment-success'}`}>{health.sampleDataEnabled ? 'Sample data mode' : 'Live Firebase mode'}</span>}
          {view === 'payments' && <button className="minor" onClick={runReconciliation}>Run safe reconciliation</button>}
        </div>
      </header>
      {health?.sampleDataEnabled && <p style={{ color: '#b42318' }}>Live mode is off. Enable LIVE_MODE on the API to prevent sample data from loading.</p>}
      {view === 'dashboard' && <>
        <section className="stats"><Stat icon={<CalendarCheck />} title="Bookings" value={bookings.length} /><Stat icon={<Users />} title="Active staff" value={staff.filter(item => item.status === 'active').length} /><Stat icon={<IndianRupee />} title="Verified collections" value={money(summary.collected_paise)} /><Stat icon={<CreditCard />} title="Successful payments" value={summary.successful_transactions || 0} /><Stat icon={<Ticket />} title="Today" value={money(summary.daily_collected_paise)} /><Stat icon={<IndianRupee />} title="Net revenue" value={money(summary.net_revenue_paise)} /></section>
        <Bookings rows={bookings.slice(0, 8)} invalidOnly={invalidOnly} setInvalidOnly={setInvalidOnly} onAssign={assign} />
      </>}
      {view === 'bookings' && <Bookings rows={rows} invalidOnly={invalidOnly} setInvalidOnly={setInvalidOnly} onAssign={assign} />}
      {view === 'payments' && <><section className="stats"><Stat icon={<IndianRupee />} title="Monthly collections" value={money(summary.monthly_collected_paise)} /><Stat icon={<CreditCard />} title="Pending verification" value={summary.pending_transactions || 0} /><Stat icon={<IndianRupee />} title="Refunds" value={money(summary.refunds_paise)} /></section><Payments rows={payments} onRefund={refund} onExport={exportPayments} onRefresh={load} /></>}
      {view === 'coupons' && <Coupons rows={coupons} onCreate={() => saveCoupon()} onEdit={saveCoupon} />}
      {view === 'staff' && <Staff rows={staff} duplicates={duplicates} onApprove={row => setStaffStatus(row, 'active')} onPause={row => setStaffStatus(row, 'inactive')} onReserve={reserve} onMerge={merge} />}
      {view === 'pricing' && <Pricing rows={pricing} onEdit={rate} />}
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
