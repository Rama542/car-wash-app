import React, { useEffect, useRef } from 'react';
import { Provider, useDispatch, useSelector, useStore } from 'react-redux';
import { ActivityIndicator, Alert, AppState, BackHandler, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { GoogleAuthProvider, PhoneAuthProvider, signInWithCredential } from 'firebase/auth';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import FirebaseRecaptchaVerifierModal from './src/components/FirebaseRecaptchaVerifierModal';
import * as Location from 'expo-location';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import QRCode from 'react-native-qrcode-svg';
import { app, auth, describeFirebaseError, AUTH_EMULATOR, emulatorVerifier } from './src/services/firebase';
import { errorMessage, onUnauthorized, setToken } from './src/services/api';
import { clearToken, loadToken, saveToken } from './src/services/session';
import { formatPlate, mapsUrl, modelOptions, OTHER_MODEL, resolvedModel, validCarModel } from './src/utils/carDetails';
import { bookingDays, dayLabel, slotsFor } from './src/utils/schedule';
import { store } from './src/store';
import { badResponse, customerApi, useGetPaymentHistoryQuery, useGetPricingQuery } from './src/store/customerApi';
import { bookingOpened, goHome, paymentUpdated, restartPayment, sessionEnded, signedOut } from './src/store/actions';
import { numberReset, otpChanged, otpSent, phoneChanged, signedIn } from './src/store/sessionSlice';
import { busyChanged, screenChanged } from './src/store/uiSlice';
import { paymentMethodChosen, paymentStarted } from './src/store/checkoutSlice';
import {
  addressChanged, areaFound, billLoaded, billRequested, billReset, carChosen, carErrorSet, carModelChosen, couponCodeChanged, couponCodeCleared,
  couponNoteSet, idempotencyKeySet, otherModelChanged, pincodeChanged, plateChanged, positionFound, serviceChosen, dateChosen, slotCheckChanged, slotChosen,
  slotCleared, slotErrorSet
} from './src/store/bookingSlice';

// Expo Go does not contain the native Google Sign-In module; importing it there crashes the app.
// Load it only in a real build (EAS / dev client). Mobile OTP sign-in works everywhere.
const GoogleSignin = (() => {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  try {
    const { GoogleSignin: module } = require('@react-native-google-signin/google-signin');
    module.configure({ webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID });
    return module;
  } catch { return null; }
})();

const BRAND = 'Clean Ova';
const GREEN = '#10a985';
const BLUE = '#176ef5';
const TOKEN_KEY = 'clean-ova-customer-token';
const POLICIES_URL = process.env.EXPO_PUBLIC_POLICIES_URL || '';
const STATUS_TEXT = { SUCCESS: 'Paid', PENDING: 'Awaiting payment', CREATED: 'Awaiting payment', VERIFYING: 'Checking payment', FAILED: 'Payment failed', EXPIRED: 'Expired', REFUND_PENDING: 'Refund in progress', REFUNDED: 'Refunded', PARTIALLY_REFUNDED: 'Partly refunded' };
const JOB_TEXT = { assigned: 'Washer being assigned', in_progress: 'Wash in progress', completed: 'Completed', cancelled: 'Cancelled' };
const bubbles = [{ top: 44, right: 34, size: 11 }, { top: 85, right: 90, size: 25 }, { top: 148, right: -6, size: 17 }, { top: 142, left: 252, size: 10 }, { top: 196, right: 57, size: 27 }, { top: 285, left: 36, size: 31 }, { top: 322, right: 42, size: 13 }, { top: 352, left: 111, size: 14 }, { top: 338, right: 108, size: 40 }, { top: 383, left: 45, size: 10 }];
const money = paise => `Rs ${((Number(paise) || 0) / 100).toFixed(2)}`;
const newIdempotencyKey = () => `cleanova-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
const COUPON_PATTERN = /^[A-Z0-9-]{3,32}$/;
// Only Razorpay's hosted checkout (https) and UPI intents supplied by our server may be opened.
const CHECKOUT_HOSTS = /(^|\.)(razorpay\.com|rzp\.io)$/i;
const safeCheckoutUrl = value => { const url = String(value || '').trim(); const host = url.match(/^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]|$)/i)?.[1]; return host && CHECKOUT_HOSTS.test(host) ? url : ''; };
const safeUpiUri = value => (/^upi:\/\/pay\?/i.test(String(value || '')) ? String(value) : '');
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VEHICLE_CONFLICT_MESSAGE = 'This vehicle already has a booking scheduled during this time slot. Please select another vehicle or choose a different time slot.';

const Button = ({ title, onPress, disabled, secondary = false }) => <Pressable disabled={disabled} onPress={onPress} style={[s.button, secondary && s.secondaryButton, disabled && s.disabled]}><Text style={[s.buttonText, secondary && s.secondaryButtonText]}>{title}</Text></Pressable>;
const RoleCard = ({ color, icon, title, subtitle, onPress }) => <Pressable style={s.roleCard} onPress={onPress}><View style={[s.roleIcon, { backgroundColor: color }]}><Text style={s.roleEmoji}>{icon}</Text></View><View style={s.roleCopy}><Text style={s.roleTitle}>{title}</Text><Text style={s.roleSubtitle}>{subtitle}</Text></View><Text style={s.chevron}>{'>'}</Text></Pressable>;
const SummaryRow = ({ label, value, strong = false, negative = false }) => <View style={s.summaryRow}><Text style={[s.summaryLabel, strong && s.summaryStrong]}>{label}</Text><Text style={[s.summaryValue, strong && s.summaryStrong, negative && s.discountValue]}>{value}</Text></View>;

function BubbleLayer() { return <>{bubbles.map((bubble, index) => <View key={index} style={[s.bubble, { width: bubble.size, height: bubble.size, borderRadius: bubble.size / 2, ...bubble }]} />)}</>; }
function FoamCar() { return <View style={s.foamCar}><View style={[s.foam, { width: 25, height: 25, left: 2, bottom: 1 }]} /><View style={[s.foam, { width: 45, height: 45, left: 20, bottom: 0 }]} /><View style={[s.foam, { width: 41, height: 41, left: 59, bottom: -2 }]} /><View style={[s.foam, { width: 27, height: 27, left: 97, bottom: 0 }]} /><View style={[s.foam, { width: 23, height: 23, left: 124, bottom: 1 }]} /><View style={s.carRoof} /><View style={s.carBody} /><View style={s.wheelLeft} /><View style={s.wheelRight} /></View>; }
const openPolicy = section => (POLICIES_URL ? Linking.openURL(`${POLICIES_URL}#${section}`).catch(() => {}) : Alert.alert(BRAND, 'Our policies will be available here soon.'));
const PolicyLink = ({ label, section }) => <Text style={s.policyLink} onPress={() => openPolicy(section)}>{label}</Text>;
function Welcome({ onCustomer, onPartner }) { return <SafeAreaView style={s.welcomeSafe}><StatusBar style="light" /><LinearGradient colors={['#132c83', '#076cf3']} style={s.welcome}><BubbleLayer /><View style={s.hero}><View style={s.brandLine}><View style={s.brandIcon}><Text style={s.brandDrop}>o</Text></View><Text style={s.brand}>{BRAND}</Text></View><Text style={s.heroTitle}>{'Showroom shine,\nright where you park.'}</Text><Text style={s.heroText}>{'Doorstep car wash across Bengaluru.\nBook in a minute, pay securely in the app.'}</Text><FoamCar /></View><View style={s.roleSheet}><Text style={s.continue}>CONTINUE AS</Text><RoleCard color="#1676ff" icon="CAR" title="Car owner" subtitle="Book a doorstep wash" onPress={onCustomer} /><RoleCard color="#11b868" icon="GO" title="Washer partner" subtitle="Accept jobs near you and earn" onPress={onPartner} /><View style={s.links}><PolicyLink label="Contact" section="contact" /><PolicyLink label="Pricing" section="pricing" /><PolicyLink label="Terms" section="terms" /><PolicyLink label="Privacy" section="privacy" /><PolicyLink label="Refunds" section="refunds" /></View><Text style={s.delivery} onPress={() => openPolicy('delivery')}>Service delivery</Text></View></LinearGradient></SafeAreaView>; }
function BookingCard({ item, onOpen }) {
  const paid = item.status === 'SUCCESS';
  return <Pressable style={s.summaryCard} onPress={() => onOpen(item)}>
    <View style={s.summaryRow}><Text style={s.cardTitle}>{item.booking?.code}</Text><Text style={[s.statusPill, paid ? s.pillOk : s.pillWarn]}>{STATUS_TEXT[item.status] || item.status}</Text></View>
    <Text style={s.addressText}>{`${String(item.booking?.date).slice(0, 10)} at ${item.booking?.time} · ${item.booking?.carModel || ''} ${item.booking?.plate || ''}`}</Text>
    {paid ? <SummaryRow label="Status" value={JOB_TEXT[item.jobStatus] || '-'} /> : null}
    {paid && item.booking?.startOtp && item.jobStatus === 'assigned' ? <SummaryRow label="Start code for your washer" value={item.booking.startOtp} strong /> : null}
    <SummaryRow label="Amount" value={money(item.amountInPaise)} />
  </Pressable>;
}
function PaymentSummary({ payment }) {
  const booking = payment.booking;
  const summary = payment.summary;
  return <View style={s.summaryCard}>
    <Text style={s.cardTitle}>Booking summary</Text>
    <SummaryRow label="Vehicle" value={String(booking.vehicle || '').toUpperCase()} />
    {booking.carModel ? <SummaryRow label="Model" value={booking.carModel} /> : null}
    {booking.plate ? <SummaryRow label="Plate" value={booking.plate} /> : null}
    <SummaryRow label="Package" value={`${booking.service} wash`} />
    <SummaryRow label="When" value={`${String(booking.date).slice(0, 10)} at ${booking.time}`} />
    <Text style={s.addressText}>{booking.address}</Text>
    <View style={s.divider} />
    <SummaryRow label="Service price" value={money(summary.serviceAmountPaise)} />
    {summary.couponCode ? <SummaryRow label={`Coupon ${summary.couponCode}`} value={`- ${money(summary.discountPaise)}`} negative /> : null}
    {summary.additionalChargesPaise > 0 ? <SummaryRow label="Additional charges" value={money(summary.additionalChargesPaise)} /> : null}
    <SummaryRow label="Taxes" value={money(summary.taxPaise)} />
    <View style={s.divider} />
    <SummaryRow label="Total payable" value={money(summary.payableAmountPaise)} strong />
  </View>;
}
function PaymentMethod({ title, subtitle, active, onPress, badge }) { return <Pressable onPress={onPress} style={[s.methodCard, active && s.methodActive]}><View style={s.methodIcon}><Text style={s.methodIconText}>UPI</Text></View><View style={s.methodCopy}><Text style={s.methodTitle}>{title}</Text><Text style={s.methodSubtitle}>{subtitle}</Text></View>{badge ? <Text style={s.methodBadge}>{badge}</Text> : null}</Pressable>; }

function Main() {
  const dispatch = useDispatch();
  const store = useStore();
  // Async handlers read the latest state from here after an await; the render's values may be old by then.
  const fresh = () => store.getState();
  const recaptcha = useRef(null);
  const slotCheckId = useRef(0);
  const appState = useRef(AppState.currentState);
  // Blocks a second tap while a network action is running (state updates are too slow for fast double taps).
  const inFlight = useRef(false);
  const once = action => async (...args) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { return await action(...args); } catch (error) { fail(error); } finally { inFlight.current = false; }
  };
  const { screen, busy } = useSelector(state => state.ui);
  const { signedIn, phone, otpCode, verificationId } = useSelector(state => state.session);
  const { pincode, address, area, car, carModel, otherModel, plate, carError, service, date: bookingDate, slot, slotError, checkingSlot, couponCode, couponNote, appliedCoupon, bill } = useSelector(state => state.booking);
  const { payment, paymentMethod } = useSelector(state => state.checkout);
  const { data: prices = [] } = useGetPricingQuery(undefined, { skip: screen !== 'wash' });
  const { data: history = [] } = useGetPaymentHistoryQuery(undefined, { skip: screen !== 'bookings' || !signedIn });
  const setScreen = value => dispatch(screenChanged(value));
  const setBusy = value => dispatch(busyChanged(value));
  /** Runs one API call; its result is returned, not kept in the store. Errors are thrown. */
  const call = (endpoint, arg) => dispatch(customerApi.endpoints[endpoint].initiate(arg, { track: false })).unwrap();
  /** Fetches a query into the shared cache (screens read it from there) and returns the data. */
  const fetchQuery = (endpoint, arg, forceRefetch = false) => dispatch(customerApi.endpoints[endpoint].initiate(arg, { subscribe: false, forceRefetch })).unwrap();
  // Today (until its last slot has started) and the next 6 days; the first one is picked by default.
  const days = bookingDays();
  const date = days.some(day => day.date === bookingDate) ? bookingDate : days[0]?.date || null;
  const slots = date ? slotsFor(date) : [];
  const model = resolvedModel(carModel, otherModel);
  const carDetailsValid = validCarModel(car, model) && Boolean(formatPlate(plate));
  const openMaps = async () => {
    const url = mapsUrl(payment?.booking || { address });
    try { await Linking.openURL(url); }
    catch { Alert.alert(BRAND, 'Google Maps could not be opened on this device.'); }
  };

  const goHomeNow = () => dispatch(goHome());
  const forgetSession = async () => { setToken(null); dispatch(signedOut()); await clearToken(TOKEN_KEY); };
  const signOut = async () => {
    await forgetSession();
    try { await GoogleSignin?.signOut(); } catch {}
    await auth.signOut().catch(() => {});
    dispatch(customerApi.util.resetApiState()); goHomeNow();
  };
  // Play Store and App Store rule: customers can delete their account inside the app.
  const removeAccount = once(async () => {
    setBusy(true);
    try { await call('deleteAccount'); } finally { setBusy(false); }
    await signOut();
    Alert.alert(BRAND, 'Your account and personal details have been deleted. Records of past payments are kept without your name or phone number, as the law requires.');
  });
  const confirmDeleteAccount = () => Alert.alert(
    'Delete your account?',
    'This removes your name, phone number, addresses, car details and photos. It cannot be undone. Unpaid slot holds are released.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete account', style: 'destructive', onPress: removeAccount }]
  );
  const fail = error => {
    if (error?.sessionExpired) return; // onUnauthorized already signed out and told the customer.
    const message = errorMessage(error);
    const firebaseHint = describeFirebaseError(error);
    const adminHint = __DEV__ && /firebase admin is not configured/i.test(message) ? 'Backend service account is missing. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY in backend/.env, then restart with npm run dev.' : '';
    Alert.alert(BRAND, firebaseHint || adminHint || message);
  };
  const bookingInput = () => {
    const position = fresh().booking.position;
    return { car_type: car, car_model: model, registration_plate: formatPlate(plate), service_type: service, pincode, address: address.trim(), latitude: position?.latitude, longitude: position?.longitude, booking_date: date, time_slot: slot || undefined, ...(appliedCoupon ? { coupon_code: appliedCoupon } : {}) };
  };
  const captureCustomerLocation = async () => { try { const permission = await Location.requestForegroundPermissionsAsync(); if (permission.status !== 'granted') return; const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }); dispatch(positionFound({ latitude: current.coords.latitude, longitude: current.coords.longitude })); } catch {} };
  const checkVehicleSlot = async selectedSlot => {
    const registrationPlate = formatPlate(plate);
    if (!selectedSlot || !date || !registrationPlate || !carDetailsValid) { dispatch(slotErrorSet('')); return true; }
    const checkId = ++slotCheckId.current;
    try {
      dispatch(slotCheckChanged(true));
      const data = await call('checkSlot', { date, time_slot: selectedSlot, pincode, registration_plate: registrationPlate });
      if (checkId !== slotCheckId.current) return data.available !== false;
      if (!data.available) { dispatch(slotErrorSet(data.error || VEHICLE_CONFLICT_MESSAGE)); return false; }
      dispatch(slotErrorSet(''));
      return true;
    } catch (error) {
      if (checkId === slotCheckId.current) fail(error);
      return true;
    } finally { if (checkId === slotCheckId.current) dispatch(slotCheckChanged(false)); }
  };

  useEffect(() => { loadToken(TOKEN_KEY).then(saved => { if (saved) { setToken(saved); dispatch(signedIn()); } }).catch(() => {}); }, []);
  // Any 401 on an authenticated call means the session is gone: drop it everywhere and ask to sign in again.
  useEffect(() => {
    let alerted = false;
    onUnauthorized(() => {
      setToken(null); clearToken(TOKEN_KEY);
      dispatch(sessionEnded()); dispatch(customerApi.util.resetApiState());
      if (!alerted) { alerted = true; Alert.alert(BRAND, 'Your session has ended. Please sign in again.', [{ text: 'OK', onPress: () => { alerted = false; } }]); }
    });
    return () => onUnauthorized(null);
  }, []);
  // Android back button walks back through the booking steps instead of closing the app.
  useEffect(() => {
    const previous = { login: 'welcome', location: 'welcome', wash: 'location', slot: 'wash', bill: 'slot', bookings: 'location', success: 'welcome', failed: 'welcome', expired: 'welcome', refund: 'welcome' };
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inFlight.current) return true;
      if (screen === 'payment') { Alert.alert(BRAND, 'Leave this payment? If you already paid, you can check it later under My bookings.', [{ text: 'Stay', style: 'cancel' }, { text: 'Leave', onPress: goHomeNow }]); return true; }
      const target = previous[screen];
      if (!target) return false;
      if (target === 'welcome') goHomeNow(); else setScreen(target);
      return true;
    });
    return () => subscription.remove();
  }, [screen]);
  useEffect(() => { if (screen === 'location') captureCustomerLocation(); }, [screen]);
  useEffect(() => { if (screen === 'slot' && date && date !== bookingDate) dispatch(dateChosen(date)); }, [screen, date, bookingDate]);
  useEffect(() => { if (slot && !slots.includes(slot)) dispatch(slotCleared()); }, [screen, date]);
  useEffect(() => { if (screen === 'slot' && slot) checkVehicleSlot(slot); }, [plate, date, slot, screen, carDetailsValid, pincode]);
  useEffect(() => { const listener = AppState.addEventListener('change', nextState => { const returnedFromUpi = /inactive|background/.test(appState.current) && nextState === 'active'; appState.current = nextState; if (returnedFromUpi && screen === 'payment' && payment?.id) verifyCurrentPayment(); }); return () => listener.remove(); }, [screen, payment?.id]);

  const finishSignIn = async credential => {
    const signed = await signInWithCredential(auth, credential);
    const firebaseIdToken = await signed.user.getIdToken();
    const data = await call('verifyPhoneToken', firebaseIdToken);
    if (!data?.token) throw new Error('Sign-in did not complete. Please try again.');
    setToken(data.token);
    await saveToken(TOKEN_KEY, data.token).catch(() => {});
    dispatch(signedIn());
    setScreen('location');
  };
  const signInWithGoogle = once(async () => {
    if (!GoogleSignin) return Alert.alert(BRAND, 'Google sign-in works in the installed app. In Expo Go, sign in with your mobile number.');
    try {
      setBusy(true);
      await GoogleSignin.hasPlayServices();
      const response = await GoogleSignin.signIn();
      if (response?.type === 'cancelled' || !response?.data?.idToken) return;
      await finishSignIn(GoogleAuthProvider.credential(response.data.idToken));
    } catch (error) { if (!/cancel/i.test(String(error?.code || error?.message))) fail(error); } finally { setBusy(false); }
  });
  const sendOtp = once(async () => {
    const digits = phone.replace(/\D/g, '');
    if (!/^[6-9]\d{9}$/.test(digits)) return Alert.alert(BRAND, 'Enter a valid 10-digit Indian mobile number.');
    try {
      setBusy(true);
      dispatch(otpSent(await new PhoneAuthProvider(auth).verifyPhoneNumber(`+91${digits}`, AUTH_EMULATOR ? emulatorVerifier : recaptcha.current)));
    } catch (error) { if (!/cancel/i.test(String(error?.message))) fail(error); } finally { setBusy(false); }
  });
  const verifyOtp = once(async () => {
    if (!verificationId || !/^\d{6}$/.test(otpCode)) return Alert.alert(BRAND, 'Enter the 6-digit OTP sent to your phone.');
    try { setBusy(true); await finishSignIn(PhoneAuthProvider.credential(verificationId, otpCode)); }
    catch (error) { fail(error); } finally { setBusy(false); }
  });
  // The bill is always priced by the server; a coupon is only applied after the server accepts it.
  const loadBill = async code => {
    try {
      setBusy(true); dispatch(billRequested());
      const input = { ...bookingInput(), coupon_code: code || undefined };
      const data = await call('validateCoupon', input);
      if (!data?.summary || !Number.isFinite(Number(data.summary.payableAmountPaise))) throw badResponse();
      const accepted = Boolean(code && data.valid && data.coupon?.code);
      dispatch(billLoaded({
        summary: data.summary,
        appliedCoupon: accepted ? data.coupon.code : '',
        note: code ? (accepted ? `${data.coupon.code} applied. You save ${money(data.summary.discountPaise)}.` : 'This coupon is not valid.') : undefined
      }));
      return true;
    } catch (error) {
      if (code && error.response && !error.sessionExpired) { dispatch(couponNoteSet(errorMessage(error, 'Coupon could not be applied.'))); return false; }
      fail(error); return false;
    } finally { setBusy(false); }
  };
  const openBill = once(async () => { if (!(await checkVehicleSlot(slot))) return; dispatch(billReset()); if (await loadBill()) setScreen('bill'); });
  const applyCoupon = once(async () => {
    const code = couponCode.trim().toUpperCase();
    if (!code) return dispatch(couponNoteSet('Enter a coupon code first.'));
    if (!COUPON_PATTERN.test(code)) return dispatch(couponNoteSet('Enter a valid coupon code (letters, numbers and dashes only).'));
    await loadBill(code);
  });
  const removeCoupon = once(async () => { dispatch(couponCodeCleared()); await loadBill(); });
  const checkArea = once(async () => {
    const pin = pincode.replace(/\D/g, '');
    if (pin.length !== 6 || address.trim().length < 8) return Alert.alert(BRAND, 'Enter a 6-digit pincode and your full parking address.');
    try {
      setBusy(true);
      const data = await call('checkPincode', pin);
      if (!data?.available) return Alert.alert('Not available', 'We do not serve this pincode yet.');
      await fetchQuery('getPricing'); // cached for 10 minutes; the wash screen reads it from the store
      dispatch(areaFound(data.area_name)); setScreen('wash');
    } catch (error) { fail(error); } finally { setBusy(false); }
  });
  const createDirectUpiPayment = once(async () => {
    try {
      setBusy(true);
      if (!(await checkVehicleSlot(slot))) return Alert.alert(BRAND, VEHICLE_CONFLICT_MESSAGE);
      const idempotencyKey = fresh().booking.idempotencyKey || newIdempotencyKey();
      dispatch(idempotencyKeySet(idempotencyKey));
      const data = await call('createPayment', { body: bookingInput(), idempotencyKey });
      if (!data?.id || !data?.booking || !data?.summary) throw badResponse();
      dispatch(paymentStarted(data)); setScreen('payment');
    } catch (error) { fail(error); } finally { setBusy(false); }
  });
  const verifyCurrentPayment = once(async () => { if (!payment?.id) return; try { setBusy(true); dispatch(paymentUpdated(await call('verifyPayment', payment.id))); } catch (error) { fail(error); } finally { setBusy(false); } });
  const loadHistory = once(async () => { try { setBusy(true); await fetchQuery('getPaymentHistory', undefined, true); setScreen('bookings'); } catch (error) { fail(error); } finally { setBusy(false); } });
  const openBooking = item => dispatch(bookingOpened(item));
  const openCheckout = async () => {
    const url = safeCheckoutUrl(payment?.checkoutUrl);
    if (!url) return Alert.alert(BRAND, 'This payment link is not valid. Please start a new payment or contact support.');
    try { setBusy(true); await call('launchPayment', { paymentId: payment.id, appHint: 'razorpay_link' }); await Linking.openURL(url); } catch (error) { fail(error); } finally { setBusy(false); }
  };
  const launchUpi = once(async () => {
    if (payment?.checkoutUrl) return openCheckout();
    const intentUri = safeUpiUri(payment?.intentUri);
    if (!intentUri) return Alert.alert('UPI is not ready', 'This payment does not have a valid merchant UPI intent. Use the QR option or contact support.');
    try { setBusy(true); await call('launchPayment', { paymentId: payment.id, appHint: 'generic_upi' }); try { await Linking.openURL(intentUri); } catch { dispatch(paymentMethodChosen('qr')); Alert.alert('No UPI app opened', 'Use the secure QR code to pay from Google Pay, PhonePe, Paytm, BHIM, or another UPI app.'); } } catch (error) { fail(error); } finally { setBusy(false); }
  });
  const downloadReceipt = once(async () => {
    try {
      setBusy(true);
      const receipt = payment?.receipt || await fetchQuery('getReceipt', payment?.id, true);
      if (!receipt || typeof receipt !== 'object') throw badResponse();
      const html = `<html><body style="font-family:Arial;padding:28px;color:#15213a"><h1>Clean Ova</h1><h2>Payment receipt</h2><p><b>Booking:</b> ${escapeHtml(receipt.bookingCode)}</p><p><b>Payment reference:</b> ${escapeHtml(receipt.paymentReference)}</p><p><b>Amount paid:</b> ${escapeHtml(money(receipt.amountInPaise))}</p><p><b>Paid at:</b> ${escapeHtml(receipt.paidAt || '')}</p><p>This receipt was generated by Clean Ova.</p></body></html>`;
      const { uri } = await Print.printToFileAsync({ html });
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: 'Save Clean Ova receipt' }); else Alert.alert('Receipt created', uri);
    } catch (error) { fail(error); } finally { setBusy(false); }
  });
  const restartPaymentNow = () => dispatch(restartPayment());
  const price = type => prices.find(item => item.car_type === car && item.service_type === type)?.price || '--';
  const setPaymentMethod = value => dispatch(paymentMethodChosen(value));

  if (screen === 'welcome') return <Welcome onCustomer={() => setScreen(signedIn ? 'location' : 'login')} onPartner={() => Alert.alert('Partner app', `Open the ${BRAND} Partner React Native app to sign in and accept work.`)} />;
  const checkoutScreen = payment?.checkoutUrl ? <><Text style={s.appTitle}>Secure payment</Text><Text style={s.appSub}>Pay with UPI, card, netbanking or wallet on Razorpay's secure page. We confirm your booking only after Razorpay confirms the payment.</Text>{payment.mode === 'test' ? <View style={s.sandboxNotice}><Text style={s.sandboxTitle}>TEST MODE</Text><Text style={s.sandboxText}>No real money moves. Use Razorpay test UPI ID success@razorpay or a test card.</Text></View> : null}<PaymentSummary payment={payment} /><View style={s.pendingCard}><Text style={s.pendingTitle}>{busy ? 'Checking your payment...' : 'After paying, come back here'}</Text><Text style={s.pendingText}>We check automatically when you return. Do not pay twice; tap Check payment if the status has not changed.</Text><Button title="Check payment" secondary disabled={busy} onPress={verifyCurrentPayment} /></View></> : null;
  const paymentScreen = checkoutScreen || (payment ? <><Text style={s.appTitle}>Secure UPI payment</Text><Text style={s.appSub}>Pay directly to the verified Clean Ova merchant account. We confirm payment only after bank/provider verification.</Text>{payment.mode === 'sandbox' ? <View style={s.sandboxNotice}><Text style={s.sandboxTitle}>SANDBOX MODE</Text><Text style={s.sandboxText}>No real payment is confirmed from an app return. A signed sandbox webhook is required for testing.</Text></View> : null}<PaymentSummary payment={payment} /><Text style={s.sectionLabel}>PAYMENT METHOD</Text><PaymentMethod title="Pay with any UPI app" subtitle="Opens the UPI app chooser on this device" active={paymentMethod === 'intent'} onPress={() => setPaymentMethod('intent')} badge="Recommended" /><PaymentMethod title="Scan secure UPI QR" subtitle="Use Google Pay, PhonePe, Paytm, BHIM, or another UPI app" active={paymentMethod === 'qr'} onPress={() => setPaymentMethod('qr')} />{paymentMethod === 'qr' ? <View style={s.qrCard}><Text style={s.cardTitle}>Scan and pay {money(payment.amountInPaise)}</Text>{payment.qrPayload ? <View style={s.qrCanvas}><QRCode value={payment.qrPayload} size={205} color="#14213c" backgroundColor="#fff" /></View> : <Text style={s.errorText}>QR is not available for this payment.</Text>}<Text style={s.qrCaption}>Reference: {payment.paymentReference}</Text><Text style={s.qrCaption}>Do not edit the amount or merchant details in your UPI app.</Text></View> : null}<View style={s.pendingCard}><Text style={s.pendingTitle}>{busy ? 'Verifying your payment...' : 'After payment, return here'}</Text><Text style={s.pendingText}>Do not pay again. Tap Verify payment while we securely check the merchant transaction status.</Text><Button title="Verify payment" secondary disabled={busy} onPress={verifyCurrentPayment} /></View></> : null);
  return <SafeAreaView style={s.appSafe}><StatusBar style="dark" /><FirebaseRecaptchaVerifierModal ref={recaptcha} firebaseConfig={app.options} /><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.appPage, screen === 'payment' && s.paymentPage]}><Pressable onPress={goHomeNow}><Text style={s.appBrand}>{'<'} {BRAND}</Text></Pressable>
    {screen === 'login' && <>
      <Text style={s.appTitle}>Your car deserves a glow.</Text>
      <Text style={s.appSub}>Sign in to book a doorstep wash.</Text>
      {GoogleSignin ? <><Button title={busy ? 'Signing in...' : 'Continue with Google'} disabled={busy} onPress={signInWithGoogle} /><Text style={s.orText}>or use your mobile number</Text></> : null}
      {!verificationId
        ? <><TextInput style={s.input} keyboardType="phone-pad" placeholder="10-digit mobile number" value={phone} onChangeText={value => dispatch(phoneChanged(value))} maxLength={10} /><Button title={busy ? 'Sending OTP...' : 'Get OTP'} secondary={Boolean(GoogleSignin)} disabled={busy || phone.length !== 10} onPress={sendOtp} /></>
        : <><Text style={s.hint}>{`Enter the 6-digit code sent to +91 ${phone}`}</Text><TextInput style={[s.input, s.plateInput]} keyboardType="number-pad" placeholder="6-digit OTP" value={otpCode} onChangeText={value => dispatch(otpChanged(value))} maxLength={6} /><Button title={busy ? 'Verifying...' : 'Verify and continue'} disabled={busy || otpCode.length !== 6} onPress={verifyOtp} /><Text style={s.policyLink} onPress={() => dispatch(numberReset())}>Change number</Text></>}
    </>}
    {screen === 'bookings' && <><Text style={s.appTitle}>My bookings</Text><Text style={s.appSub}>Show the start code to your washer when they arrive.</Text>{history.map(item => <BookingCard key={item.id} item={item} onOpen={openBooking} />)}{!history.length && !busy ? <Text style={s.hint}>No bookings yet.</Text> : null}<Button title="Book a new wash" onPress={() => setScreen('location')} /><Button title="Refresh" secondary disabled={busy} onPress={loadHistory} /></>}
    {screen === 'location' && <View style={s.accountRow}><Text style={s.policyLink} onPress={loadHistory}>My bookings</Text><Text style={s.policyLink} onPress={signOut}>Sign out</Text><Text style={[s.policyLink, s.dangerLink]} onPress={confirmDeleteAccount}>Delete account</Text></View>}
    {screen === 'location' && <><Text style={s.appTitle}>Where should we come?</Text><Text style={s.appSub}>Your location is only used to guide your washer after booking.</Text><TextInput style={s.input} keyboardType="number-pad" value={pincode} onChangeText={value => dispatch(pincodeChanged(value))} maxLength={6} placeholder="Pincode" /><TextInput style={[s.input, s.address]} multiline placeholder="Full parking address" value={address} onChangeText={value => dispatch(addressChanged(value))} maxLength={500} /><Button title="Check availability" disabled={busy || pincode.length !== 6 || address.trim().length < 8} onPress={checkArea} /></>}
    {screen === 'wash' && <>
      <Text style={s.appTitle}>{area}</Text>
      <Text style={s.appSub}>Select your car model, number plate and wash type.</Text>
      <View style={s.row}>{['hatchback', 'sedan', 'suv'].map(item => <Pressable key={item} onPress={() => dispatch(carChosen(item))} style={[s.choice, car === item && s.selected]}><Text style={s.choiceText}>{item.toUpperCase()}</Text></Pressable>)}</View>
      <View style={s.fieldGroup}>
        <Text style={s.sectionLabel}>CAR MODEL</Text>
        <View style={s.row}>{modelOptions(car).map(item => <Pressable key={item} onPress={() => dispatch(carModelChosen(item))} style={[s.choice, carModel === item && s.selected]}><Text style={s.choiceText}>{item}</Text></Pressable>)}</View>
        {carModel === OTHER_MODEL ? <TextInput style={s.input} placeholder="e.g. Ford EcoSport" value={otherModel} onChangeText={value => dispatch(otherModelChanged(value))} maxLength={40} /> : null}
      </View>
      <View style={s.fieldGroup}>
        <Text style={s.sectionLabel}>NUMBER PLATE</Text>
        <TextInput style={[s.input, s.plateInput]} autoCapitalize="characters" placeholder="KA 03 MN 4521" value={plate} onChangeText={value => dispatch(plateChanged(value))} maxLength={16} />
        <Text style={s.hint}>Valid formats: KA 03 MN 4521 or 22 BH 1234 AA</Text>
      </View>
      {carError ? <Text style={s.errorText}>{carError}</Text> : null}
      {['normal', 'deep'].map(item => <Pressable key={item} onPress={() => dispatch(serviceChosen(item))} style={[s.wash, service === item && s.selected]}><Text style={s.choiceText}>{item === 'normal' ? 'Normal wash' : 'Deep wash'}</Text><Text style={s.price}>Rs {price(item)}</Text></Pressable>)}
      <Button title="Choose time" onPress={() => { if (!carDetailsValid) { dispatch(carErrorSet('Select a valid car model and enter a valid number plate.')); return; } dispatch(carErrorSet('')); setScreen('slot'); }} />
    </>}
    {screen === 'slot' && <><Text style={s.appTitle}>Choose your time</Text><Text style={s.appSub}>Pick a day, then a 30-minute arrival slot.</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.dayRow}>{days.map(day => <Pressable key={day.date} onPress={() => dispatch(dateChosen(day.date))} style={[s.slot, date === day.date && s.selected]}><Text style={s.choiceText}>{day.label}</Text></Pressable>)}</ScrollView>{!slots.length ? <Text style={s.errorText}>No slots are open right now. Please try again in a little while.</Text> : null}<View style={s.row}>{slots.map(item => <Pressable key={item} onPress={() => dispatch(slotChosen(item))} style={[s.slot, slot === item && s.selected]}><Text>{item}</Text></Pressable>)}</View>{checkingSlot ? <Text style={s.hint}>Checking this vehicle's schedule...</Text> : null}{slotError ? <Text style={s.errorText}>{slotError}</Text> : null}<Button title={busy ? 'Preparing your bill...' : 'Review bill'} disabled={!slot || !carDetailsValid || busy || checkingSlot || Boolean(slotError)} onPress={openBill} /></>}
    {screen === 'bill' && !bill && !busy ? <><Text style={s.appTitle}>Review your bill</Text><Text style={s.appSub}>Your booking details changed. Please choose your time again to see the updated bill.</Text><Button title="Choose time" onPress={() => setScreen('slot')} /></> : null}
    {screen === 'bill' && bill && <>
      <Text style={s.appTitle}>Review your bill</Text>
      <Text style={s.appSub}>{`${String(car).toUpperCase()} · ${model} · ${formatPlate(plate)}\n${dayLabel(date)} at ${slot}`}</Text>
      <View style={s.summaryCard}>
        <Text style={s.cardTitle}>Billing summary</Text>
        <SummaryRow label={`${service === 'normal' ? 'Normal' : 'Deep'} wash`} value={money(bill.serviceAmountPaise)} />
        {appliedCoupon ? <SummaryRow label={`Coupon ${appliedCoupon}`} value={`- ${money(bill.discountPaise)}`} negative /> : null}
        {bill.additionalChargesPaise > 0 ? <SummaryRow label="Additional charges" value={money(bill.additionalChargesPaise)} /> : null}
        {bill.taxPaise > 0 ? <SummaryRow label="Taxes" value={money(bill.taxPaise)} /> : null}
        <View style={s.divider} />
        <SummaryRow label="Total payable" value={money(bill.payableAmountPaise)} strong />
      </View>
      <View style={s.couponBox}>
        <Text style={s.cardTitle}>Coupon code</Text>
        {appliedCoupon
          ? <View style={s.couponRow}><Text style={[s.couponNote, { flex: 1 }]}>{couponNote || `${appliedCoupon} applied`}</Text><Pressable style={s.removeButton} disabled={busy} onPress={removeCoupon}><Text style={s.removeText}>Remove</Text></Pressable></View>
          : <><View style={s.couponRow}><TextInput style={[s.input, s.couponInput]} autoCapitalize="characters" autoCorrect={false} placeholder="Enter coupon code" value={couponCode} onChangeText={value => dispatch(couponCodeChanged(value))} maxLength={32} /><Pressable style={[s.applyButton, busy && s.disabled]} disabled={busy} onPress={applyCoupon}><Text style={s.applyText}>Apply</Text></Pressable></View>{couponNote ? <Text style={s.errorText}>{couponNote}</Text> : null}</>}
      </View>
      <Button title={busy ? 'Preparing secure payment...' : `Pay ${money(bill.payableAmountPaise)}`} disabled={busy} onPress={createDirectUpiPayment} />
      <Button title="Change time" secondary disabled={busy} onPress={() => setScreen('slot')} />
    </>}
    {screen === 'payment' && paymentScreen}
    {screen === 'success' && <><Text style={s.success}>OK</Text><Text style={s.appTitle}>Booking confirmed</Text><Text style={s.appSub}>Your payment is verified. Show the start code to your washer when they arrive; you can always find it under My bookings.</Text><View style={s.successCard}><SummaryRow label="Booking" value={payment?.booking?.code} /><SummaryRow label="Payment" value={payment?.paymentReference} /><SummaryRow label="Amount paid" value={money(payment?.amountInPaise)} strong /><SummaryRow label="Scheduled service" value={`${String(payment?.booking?.date).slice(0, 10)} at ${payment?.booking?.time}`} />{payment?.booking?.startOtp ? <SummaryRow label="Start OTP" value={payment.booking.startOtp} strong /> : null}</View><Button title="View on Google Maps" secondary onPress={openMaps} /><Button title="Download receipt" secondary onPress={downloadReceipt} /><Button title="My bookings" secondary onPress={loadHistory} /><Button title="Return to home" secondary onPress={goHomeNow} /></>}
    {screen === 'failed' && <><Text style={s.failedSymbol}>!</Text><Text style={s.appTitle}>Payment was not completed</Text><Text style={s.appSub}>{payment?.failureReason || 'No money was confirmed by Clean Ova.'}</Text><Button title="Try another UPI payment" onPress={restartPaymentNow} /><Button title="Return to home" secondary onPress={goHomeNow} /></>}
    {screen === 'expired' && <><Text style={s.failedSymbol}>!</Text><Text style={s.appTitle}>Payment window expired</Text><Text style={s.appSub}>Your slot reservation has been released. You have not been charged by Clean Ova.</Text><Button title="Choose another time" onPress={restartPaymentNow} /></>}
    {screen === 'refund' && <><Text style={s.failedSymbol}>i</Text><Text style={s.appTitle}>Payment needs resolution</Text><Text style={s.appSub}>We received a payment after the reservation could not be confirmed. A refund request has been recorded; our team will process it through the approved bank provider.</Text><Button title="Return to home" onPress={goHomeNow} /></>}
    {busy && screen !== 'login' ? <ActivityIndicator color={GREEN} /> : null}
  </ScrollView>{screen === 'payment' && <View style={s.stickyBar}><Button title={payment?.checkoutUrl ? `Pay ${money(payment?.amountInPaise)} securely` : paymentMethod === 'qr' ? 'I have paid - verify now' : `Pay ${money(payment?.amountInPaise)} with UPI`} disabled={busy} onPress={paymentMethod === 'qr' && !payment?.checkoutUrl ? verifyCurrentPayment : launchUpi} /></View>}</SafeAreaView>;
}

const s = StyleSheet.create({
  orText: { textAlign: 'center', color: '#64748b', fontSize: 13 }, removeButton: { borderWidth: 1, borderColor: '#f1b8b2', backgroundColor: '#fff', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12 }, removeText: { color: '#b42318', fontWeight: '800' },
  policyLink: { color: '#176ef5', fontWeight: '700' }, accountRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, marginTop: 4 }, dangerLink: { color: '#c62828' },
  statusPill: { fontSize: 11, fontWeight: '800', paddingVertical: 4, paddingHorizontal: 9, borderRadius: 100, overflow: 'hidden' }, pillOk: { backgroundColor: '#e1f8ef', color: '#087a5d' }, pillWarn: { backgroundColor: '#fff0cf', color: '#966600' },
  fieldGroup: { gap: 10, marginTop: 4 }, plateInput: { letterSpacing: 1.2 }, hint: { color: '#64748b', fontSize: 12, lineHeight: 18 },
  welcomeSafe: { flex: 1, backgroundColor: '#132c83' }, welcome: { flex: 1, overflow: 'hidden' }, bubble: { position: 'absolute', borderWidth: 1.5, borderColor: '#88c9ff90', backgroundColor: '#5aaaff32' }, hero: { flex: 1, paddingHorizontal: 25, paddingTop: 24 }, brandLine: { flexDirection: 'row', alignItems: 'center', gap: 11 }, brandIcon: { width: 47, height: 47, borderRadius: 14, backgroundColor: '#1d68fb', justifyContent: 'center', alignItems: 'center' }, brandDrop: { color: '#fff', fontSize: 28, fontWeight: '900' }, brand: { fontSize: 26, fontWeight: '800', color: '#fff', letterSpacing: -1 }, heroTitle: { fontSize: 42, lineHeight: 43, fontWeight: '800', letterSpacing: -2, color: '#fff', marginTop: 46 }, heroText: { fontSize: 18, lineHeight: 27, color: '#f1f7ff', marginTop: 18 }, foamCar: { position: 'absolute', width: 150, height: 88, bottom: -21, left: '47%' }, foam: { position: 'absolute', backgroundColor: '#fff', borderWidth: 1, borderColor: '#dfe5ea', borderRadius: 100, shadowColor: '#0d337c', shadowOpacity: .16, shadowRadius: 4, elevation: 2 }, carRoof: { position: 'absolute', left: 38, bottom: -14, width: 77, height: 42, backgroundColor: '#25364a', borderTopLeftRadius: 35, borderTopRightRadius: 35 }, carBody: { position: 'absolute', left: 16, bottom: -35, width: 123, height: 36, backgroundColor: '#24354b', borderRadius: 10 }, wheelLeft: { position: 'absolute', left: 30, bottom: -43, width: 24, height: 24, borderRadius: 12, backgroundColor: '#101c2e' }, wheelRight: { position: 'absolute', right: 14, bottom: -43, width: 24, height: 24, borderRadius: 12, backgroundColor: '#101c2e' }, roleSheet: { backgroundColor: '#fff', padding: 25, paddingTop: 27, borderTopLeftRadius: 40, borderTopRightRadius: 40, gap: 12 }, continue: { fontSize: 14, fontWeight: '800', letterSpacing: 1.3, color: '#65738c', marginBottom: 5 }, roleCard: { minHeight: 88, borderWidth: 1, borderColor: '#dee6f1', borderRadius: 23, padding: 16, flexDirection: 'row', alignItems: 'center' }, roleIcon: { width: 54, height: 54, borderRadius: 17, justifyContent: 'center', alignItems: 'center' }, roleEmoji: { color: '#fff', fontWeight: '800', fontSize: 12 }, roleCopy: { marginLeft: 17, flex: 1 }, roleTitle: { fontSize: 19, fontWeight: '800', color: '#17223b' }, roleSubtitle: { fontSize: 16, color: '#6c7b94', marginTop: 4 }, chevron: { fontSize: 23, color: '#5e6e86', fontWeight: '600' }, links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 20, rowGap: 5, marginTop: 7 }, delivery: { color: '#64748b', textDecorationLine: 'underline', alignSelf: 'center', fontSize: 15 },
  appSafe: { flex: 1, backgroundColor: '#f5f8ff' }, appPage: { padding: 25, gap: 17, paddingBottom: 44 }, paymentPage: { paddingBottom: 120 }, appBrand: { fontSize: 21, fontWeight: '800', color: '#123f9c' }, appTitle: { fontSize: 31, lineHeight: 36, fontWeight: '800', letterSpacing: -1, color: '#14213c', marginTop: 16 }, appSub: { fontSize: 16, lineHeight: 23, color: '#64748b' }, input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#dbe4f0', borderRadius: 14, padding: 16, fontSize: 17, color: '#15213a' }, address: { height: 92, textAlignVertical: 'top' }, button: { backgroundColor: GREEN, padding: 17, borderRadius: 14, alignItems: 'center' }, buttonText: { color: '#fff', fontWeight: '800', fontSize: 16 }, secondaryButton: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#b9d8cd' }, secondaryButtonText: { color: '#087b5f' }, disabled: { opacity: .45 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 }, choice: { backgroundColor: '#fff', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#dbe4f0' }, choiceText: { fontWeight: '700', textTransform: 'capitalize', color: '#17223b' }, selected: { borderColor: GREEN, borderWidth: 2, backgroundColor: '#e9fbf5' }, wash: { backgroundColor: '#fff', padding: 18, borderRadius: 14, borderWidth: 1, borderColor: '#dbe4f0', flexDirection: 'row', justifyContent: 'space-between' }, price: { fontSize: 17, fontWeight: '800', color: GREEN }, slot: { backgroundColor: '#fff', padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#dbe4f0' }, couponBox: { backgroundColor: '#eef5ff', borderRadius: 18, padding: 15, gap: 10 }, couponRow: { flexDirection: 'row', gap: 9, alignItems: 'center' }, dayRow: { gap: 9, paddingRight: 8 }, couponInput: { flex: 1, paddingVertical: 13 }, applyButton: { backgroundColor: BLUE, paddingVertical: 15, paddingHorizontal: 15, borderRadius: 12 }, applyText: { color: '#fff', fontWeight: '800' }, couponNote: { color: '#087b5f', fontWeight: '700', lineHeight: 19 },
  sandboxNotice: { backgroundColor: '#fff4d8', borderWidth: 1, borderColor: '#f4d996', borderRadius: 14, padding: 14, gap: 4 }, sandboxTitle: { color: '#875b00', fontSize: 12, fontWeight: '900', letterSpacing: 1 }, sandboxText: { color: '#76581a', lineHeight: 19 }, summaryCard: { backgroundColor: '#fff', borderRadius: 18, padding: 18, gap: 10, borderWidth: 1, borderColor: '#dbe4f0' }, cardTitle: { fontSize: 17, fontWeight: '800', color: '#17223b' }, summaryRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 14 }, summaryLabel: { color: '#64748b', flex: 1 }, summaryValue: { color: '#17223b', flexShrink: 1, textAlign: 'right' }, summaryStrong: { fontWeight: '800', color: '#14213c', fontSize: 16 }, discountValue: { color: '#087b5f' }, addressText: { color: '#64748b', lineHeight: 20 }, divider: { height: 1, backgroundColor: '#e6edf5', marginVertical: 3 }, sectionLabel: { fontSize: 12, letterSpacing: 1.2, fontWeight: '900', color: '#65738c', marginTop: 4 }, methodCard: { backgroundColor: '#fff', padding: 15, borderRadius: 16, borderWidth: 1, borderColor: '#dbe4f0', flexDirection: 'row', alignItems: 'center', gap: 12 }, methodActive: { borderWidth: 2, borderColor: BLUE, backgroundColor: '#f6faff' }, methodIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: '#17223b', justifyContent: 'center', alignItems: 'center' }, methodIconText: { color: '#fff', fontSize: 11, fontWeight: '900' }, methodCopy: { flex: 1 }, methodTitle: { color: '#17223b', fontSize: 16, fontWeight: '800' }, methodSubtitle: { color: '#64748b', marginTop: 3, lineHeight: 18 }, methodBadge: { color: '#087b5f', fontSize: 11, fontWeight: '800' }, qrCard: { alignItems: 'center', backgroundColor: '#fff', padding: 20, borderRadius: 18, gap: 12, borderWidth: 1, borderColor: '#dbe4f0' }, qrCanvas: { padding: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: '#edf1f6', borderRadius: 12 }, qrCaption: { color: '#64748b', fontSize: 12, textAlign: 'center', lineHeight: 18 }, errorText: { color: '#b42318' }, pendingCard: { backgroundColor: '#eafaf5', borderRadius: 17, padding: 16, gap: 9 }, pendingTitle: { color: '#075f4b', fontWeight: '800', fontSize: 16 }, pendingText: { color: '#43796b', lineHeight: 20 }, stickyBar: { backgroundColor: '#f5f8ff', borderTopWidth: 1, borderColor: '#dbe4f0', paddingHorizontal: 20, paddingVertical: 12 }, success: { fontSize: 38, fontWeight: '900', textAlign: 'center', color: GREEN, marginTop: 28 }, failedSymbol: { fontSize: 42, fontWeight: '900', textAlign: 'center', color: '#c43b32', marginTop: 28 }, successCard: { backgroundColor: '#eafaf5', borderRadius: 18, padding: 18, gap: 12 }
});

export default function App() {
  return <Provider store={store}><SafeAreaProvider><Main /></SafeAreaProvider></Provider>;
}
