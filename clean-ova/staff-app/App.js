import React, { useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Linking, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import { PhoneAuthProvider, getIdToken, signInWithCredential } from 'firebase/auth';
import { app, auth, describeFirebaseError } from './src/services/firebase';
import FirebaseRecaptchaVerifierModal from './src/components/FirebaseRecaptchaVerifierModal';

const api = axios.create({ baseURL: process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:5000/api', timeout: 20000 });
const C = '#11a683';
const DEFAULT_REGION = { latitude: 12.9716, longitude: 77.5946, latitudeDelta: 0.08, longitudeDelta: 0.08 };
const TOKEN_KEY = 'clean-ova-staff-token';
const PROFILE_KEY = 'clean-ova-staff-profile';

const B = ({ title, onPress, disabled, secondary }) => <Pressable style={[s.b, secondary && s.secondary, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={onPress}><Text style={[s.bt, secondary && s.secondaryText]}>{title}</Text></Pressable>;

function JobMap({ job, staffLocation }) {
  const latitude = Number(job.customer_lat);
  const longitude = Number(job.customer_lng);
  const hasCustomer = Number.isFinite(latitude) && Number.isFinite(longitude);
  const region = hasCustomer ? { latitude, longitude, latitudeDelta: 0.012, longitudeDelta: 0.012 } : DEFAULT_REGION;
  return <View style={s.mapWrap}>
    <MapView style={s.map} initialRegion={region} region={region}>
      {hasCustomer && <Marker coordinate={{ latitude, longitude }} title="Customer parking" description={job.address} pinColor="#1676ff" />}
      {staffLocation && <Marker coordinate={staffLocation} title="Your location" pinColor={C} />}
    </MapView>
    {!hasCustomer && <View style={s.mapNotice}><Text style={s.mapNoticeText}>Customer GPS is unavailable. Navigation will use the saved address.</Text></View>}
  </View>;
}

export default function App() {
  const recaptcha = useRef(null);
  const [token, setToken] = useState('');
  const [profile, setProfile] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [tab, setTab] = useState('upcoming');
  const [job, setJob] = useState();
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [phase, setPhase] = useState();
  const [photos, setPhotos] = useState([]);
  const [staffLocation, setStaffLocation] = useState();
  const [authMode, setAuthMode] = useState('signin');
  const [authPhone, setAuthPhone] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [verificationId, setVerificationId] = useState('');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regArea, setRegArea] = useState('');
  const [regVehicle, setRegVehicle] = useState('hatchback');
  const [authMessage, setAuthMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = (bearer = token) => ({ headers: { Authorization: `Bearer ${bearer}` } });

  const signOut = async () => {
    await AsyncStorage.multiRemove([TOKEN_KEY, PROFILE_KEY]);
    setToken(''); setProfile(null); setJobs([]); setJob(); setPhase(); setPhotos([]);
  };

  const load = async (nextTab = tab, bearer = token) => {
    try {
      setTab(nextTab);
      setJobs((await api.get(`/staff/jobs?status=${nextTab}`, headers(bearer))).data);
    } catch (error) {
      if (error.response?.status === 401) await signOut();
      Alert.alert('Could not load jobs', error.response?.data?.error || error.message);
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const [savedToken, savedProfile] = await Promise.all([AsyncStorage.getItem(TOKEN_KEY), AsyncStorage.getItem(PROFILE_KEY)]);
        if (!savedToken) return;
        setToken(savedToken);
        setProfile(savedProfile ? JSON.parse(savedProfile) : null);
        await load('upcoming', savedToken);
      } catch { await AsyncStorage.multiRemove([TOKEN_KEY, PROFILE_KEY]); }
    })();
  }, []);

  const recordLocation = async location => {
    const point = { latitude: location.coords.latitude, longitude: location.coords.longitude };
    setStaffLocation(point);
    try { await api.post('/staff/location', point, headers()); } catch {}
  };

  const requestLocation = async () => {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') return Alert.alert('Location permission needed', 'Allow location so the customer can see your arrival progress.');
    const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    await recordLocation(location);
  };

  useEffect(() => {
    let subscription;
    if (!job || !token) return undefined;
    (async () => {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') return;
      const initial = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      await recordLocation(initial);
      subscription = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 15000, distanceInterval: 20 }, recordLocation);
    })();
    return () => subscription?.remove();
  }, [job?.id, token]);

  const phoneNumber = () => {
    const digits = String(authPhone).replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
    if (digits.length === 10) return `+91${digits}`;
    return '';
  };

  const sendOtp = async () => {
    const number = phoneNumber();
    if (!number) return Alert.alert('Invalid phone', 'Enter a 10-digit Indian mobile number or a full +91 number.');
    if (authMode === 'register' && (!regName.trim() || !regArea.trim())) return Alert.alert('Missing details', 'Enter your full name and service area.');
    try {
      setBusy(true); setAuthMessage('');
      const provider = new PhoneAuthProvider(auth);
      const id = await provider.verifyPhoneNumber(number, recaptcha.current);
      setVerificationId(id);
      setAuthMessage(`OTP sent to ${number}. It may take a few seconds to arrive.`);
    } catch (error) {
      setAuthMessage(describeFirebaseError(error));
      Alert.alert('Could not send OTP', describeFirebaseError(error) || error.message);
    } finally { setBusy(false); }
  };

  const submitAuth = async () => {
    if (!authCode.trim()) return Alert.alert('Enter OTP', 'Enter the 6-digit OTP sent to your phone.');
    try {
      setBusy(true); setAuthMessage('');
      const credential = PhoneAuthProvider.credential(verificationId, authCode.trim());
      const result = await signInWithCredential(auth, credential);
      const firebase_id_token = await getIdToken(result.user, true);
      if (authMode === 'register') {
        await api.post('/staff/register', {
          firebase_id_token,
          name: regName.trim(),
          phone: phoneNumber(),
          email: regEmail.trim() || undefined,
          area: regArea.trim(),
          vehicle: regVehicle
        });
        setAuthMode('signin'); setVerificationId(''); setAuthCode('');
        setAuthMessage('Registration received. The owner must approve your account before you can sign in.');
        return;
      }
      const { data } = await api.post('/auth/firebase', { firebase_id_token, app_role: 'staff' });
      await AsyncStorage.setItem(TOKEN_KEY, data.token);
      await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(data.profile || {}));
      setToken(data.token); setProfile(data.profile || null); setVerificationId(''); setAuthCode('');
      await load('upcoming', data.token);
    } catch (error) {
      const message = error.response?.data?.error || describeFirebaseError(error) || error.message;
      setAuthMessage(message);
      Alert.alert(authMode === 'register' ? 'Registration failed' : 'Sign in failed', message);
    } finally { setBusy(false); }
  };

  const openJob = async item => {
    setPhase(); setPhotos([]); setOtp(''); setOtpError(''); setJob(item);
    Alert.alert('New customer location', item.customer_lat && item.customer_lng ? 'Customer parking is ready on the map. Tap Navigate to start directions.' : 'Customer address is ready. Tap Navigate to open directions.');
    await requestLocation().catch(() => {});
  };

  const navigate = () => {
    const hasCoordinates = Number.isFinite(Number(job.customer_lat)) && Number.isFinite(Number(job.customer_lng));
    const destination = hasCoordinates ? `${job.customer_lat},${job.customer_lng}` : encodeURIComponent(job.address);
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`);
  };

  const start = async () => {
    if (!/^\d{4}$/.test(otp)) {
      setOtpError('Enter the 4-digit Start OTP shown to the customer.');
      return;
    }
    try {
      setOtpBusy(true);
      setOtpError('');
      const { data } = await api.post('/staff/verify-otp', { booking_id: job.id, entered_otp: otp }, headers());
      if (!data?.success) throw new Error(data?.error || 'The OTP was not accepted.');
      setPhase('before');
      setPhotos([]);
      setOtp('');
    } catch (error) {
      const message = error.response?.data?.error || error.message;
      setOtpError(message);
      Alert.alert('Start OTP not accepted', message);
    } finally { setOtpBusy(false); }
  };

  const photo = async () => {
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7 });
    if (!result.canceled) setPhotos([...photos, result.assets[0]]);
  };

  const upload = async () => {
    try {
      if (photos.length < 4) return Alert.alert('Four required', `Capture at least four ${phase} photos.`);
      const form = new FormData();
      form.append('booking_id', String(job.id));
      form.append('phase', phase);
      photos.forEach((item, index) => form.append('photos', { uri: item.uri, name: `${phase}-${index}.jpg`, type: 'image/jpeg' }));
      await api.post('/staff/upload-photos', form, { ...headers(), headers: { ...headers().headers, 'Content-Type': 'multipart/form-data' } });
      if (phase === 'before') { setPhase('after'); setPhotos([]); return; }
      await api.post('/staff/complete-job', { booking_id: job.id, staff_remarks: 'Completed via partner app' }, headers());
      Alert.alert('Saved', 'Photos uploaded and job completed.');
      setJob(); setPhase(); load('completed');
    } catch (error) { Alert.alert('Upload failed', error.response?.data?.error || error.message); }
  };

  if (!token) return <SafeAreaView style={s.page}>
    <FirebaseRecaptchaVerifierModal ref={recaptcha} firebaseConfig={app.options} />
    <ScrollView contentContainerStyle={s.page}>
      <Text style={s.logo}>Clean Ova Partner</Text>
      <Text style={s.title}>{authMode === 'register' ? 'Washer registration' : 'Washer sign in'}</Text>
      <Text style={s.note}>{authMode === 'register' ? 'Register once with your mobile number. The owner approves new washers before jobs are assigned.' : 'Sign in with the same mobile number used for registration.'}</Text>
      {authMode === 'register' && <>
        <TextInput style={s.in} placeholder="Full name" value={regName} onChangeText={setRegName} autoCapitalize="words" />
        <TextInput style={s.in} placeholder="Email (optional)" value={regEmail} onChangeText={setRegEmail} autoCapitalize="none" keyboardType="email-address" />
        <TextInput style={s.in} placeholder="Service area, e.g. Whitefield" value={regArea} onChangeText={setRegArea} />
        <View style={s.row}>{['hatchback', 'sedan', 'suv'].map(item => <Pressable key={item} onPress={() => setRegVehicle(item)} style={[s.choice, regVehicle === item && s.selected]}><Text style={s.choiceText}>{item.toUpperCase()}</Text></Pressable>)}</View>
      </>}
      <TextInput style={s.in} placeholder="Mobile number" value={authPhone} onChangeText={setAuthPhone} keyboardType="phone-pad" editable={!verificationId} />
      {!verificationId
        ? <B title="Send OTP" disabled={busy} onPress={sendOtp} />
        : <>
          <TextInput style={s.in} placeholder="6-digit OTP" value={authCode} onChangeText={setAuthCode} keyboardType="number-pad" maxLength={6} />
          <B title={authMode === 'register' ? 'Register washer' : 'Verify and sign in'} disabled={busy} onPress={submitAuth} />
          <B secondary title="Change number" disabled={busy} onPress={() => { setVerificationId(''); setAuthCode(''); setAuthMessage(''); }} />
        </>}
      {authMessage ? <Text style={s.message}>{authMessage}</Text> : null}
      <B secondary title={authMode === 'register' ? 'Already registered? Sign in' : 'New washer? Register'} onPress={() => { setAuthMode(authMode === 'register' ? 'signin' : 'register'); setVerificationId(''); setAuthCode(''); setAuthMessage(''); }} />
    </ScrollView>
  </SafeAreaView>;

  if (job && !phase) return <SafeAreaView style={s.full}><ScrollView contentContainerStyle={s.page}>
    <View style={s.jobTop}><Text style={s.logo}>Clean Ova Partner</Text><B secondary title="Back to jobs" onPress={() => setJob()} /></View>
    <View style={s.stepRow}>
      <View style={[s.step, s.stepDone]}><Text style={s.stepText}>1 Arrived</Text></View>
      <View style={s.step}><Text style={s.stepText}>2 Inspect</Text></View>
      <View style={s.step}><Text style={s.stepText}>3 Wash</Text></View>
      <View style={s.step}><Text style={s.stepText}>4 Complete</Text></View>
    </View>
    <View style={s.tripCard}>
      <View style={s.jobTop}>
        <Text style={s.title}>{job.booking_code}</Text>
        <Text style={[s.badge, job.payment_status === 'paid' ? s.badgeOk : s.badgeWarn]}>{job.payment_status === 'paid' ? 'Payment verified' : 'Payment pending'}</Text>
      </View>
      <Text style={s.customer}>{job.customer_name}</Text>
      <Text style={s.address}>{job.address}</Text>
      <Text style={s.note}>{[String(job.car_type || '').toUpperCase(), job.car_model, job.registration_plate, `${job.service_type} wash`, job.time_slot].filter(Boolean).join(' · ')}</Text>
    </View>
    <JobMap job={job} staffLocation={staffLocation} />
    <B title="Navigate to customer" onPress={navigate} />
    <B title="Refresh my location" secondary onPress={requestLocation} />
    <View style={s.otpCard}>
      <Text style={s.otpTitle}>Start OTP</Text>
      <Text style={s.note}>Ask the customer for the 4-digit OTP shown after payment. The washer app never shows this code.</Text>
      <TextInput style={[s.in, s.otpInput]} placeholder="0000" keyboardType="number-pad" value={otp} onChangeText={value => { setOtp(value.replace(/\D/g, '').slice(0, 4)); setOtpError(''); }} maxLength={4} />
      {otpError ? <Text style={s.errorText}>{otpError}</Text> : null}
      <B title={otpBusy ? 'Verifying OTP…' : 'Verify and start wash'} disabled={otpBusy || otp.length !== 4} onPress={start} />
    </View>
  </ScrollView></SafeAreaView>;

  if (job) return <SafeAreaView style={s.page}>
    <Text style={s.title}>{phase === 'before' ? 'Before inspection' : 'After inspection'}</Text>
    <Text>{photos.length}/4 photos captured</Text>
    <B title="Capture photo" onPress={photo} />
    <B title={phase === 'before' ? 'Upload before photos' : 'Upload & complete job'} disabled={photos.length < 4} onPress={upload} />
  </SafeAreaView>;

  return <SafeAreaView style={s.full}><View style={s.page}>
    <View style={s.jobTop}><Text style={s.logo}>Clean Ova Partner</Text><B secondary title="Sign out" onPress={signOut} /></View>
    {profile?.name ? <Text style={s.note}>{profile.name}{profile.area ? ` · ${profile.area}` : ''}</Text> : null}
    <View style={s.tabs}>{['upcoming', 'in_progress', 'completed'].map(item => <Pressable key={item} onPress={() => load(item)}><Text style={[s.tab, tab === item && { color: C }]}>{item}</Text></Pressable>)}</View>
    <FlatList data={jobs} keyExtractor={item => String(item.id)} renderItem={({ item }) => <Pressable style={s.job} onPress={() => openJob(item)}>
      <View style={s.jobTop}><Text style={s.jobCode}>{item.booking_code} · {item.time_slot}</Text><Text style={s.locationDot}>●</Text></View>
      <Text>{item.customer_name}</Text>
      <Text numberOfLines={1}>{item.address}</Text>
      {item.car_model || item.registration_plate ? <Text style={s.note}>{[item.car_model, item.registration_plate].filter(Boolean).join(' · ')}</Text> : null}
      <Text style={s.openMap}>Open map & navigate →</Text>
    </Pressable>} />
  </View></SafeAreaView>;
}

const s = StyleSheet.create({
  stepRow: { flexDirection: 'row', gap: 6 }, step: { flex: 1, padding: 9, borderRadius: 8, backgroundColor: '#e8f0ed', alignItems: 'center' },
  stepDone: { backgroundColor: C }, stepText: { fontSize: 10, fontWeight: '800', color: '#36564d' },
  tripCard: { backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#e5efeb', padding: 16, gap: 8 },
  badge: { fontSize: 10, fontWeight: '800', paddingVertical: 5, paddingHorizontal: 8, borderRadius: 100 },
  badgeOk: { backgroundColor: '#e1f8ef', color: '#087a5d' }, badgeWarn: { backgroundColor: '#fff0cf', color: '#966600' },
  otpCard: { backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#e5efeb', padding: 16, gap: 12 },
  otpTitle: { fontSize: 17, fontWeight: '800', color: '#14213c' }, otpInput: { textAlign: 'center', fontSize: 26, letterSpacing: 12, fontWeight: '800', color: '#14213c' },
  errorText: { color: '#b42318', lineHeight: 18 },
  full: { flex: 1, backgroundColor: '#f6fbf9' }, page: { flexGrow: 1, padding: 22, gap: 16, backgroundColor: '#f6fbf9' },
  logo: { fontSize: 25, fontWeight: '800', color: C }, title: { fontSize: 27, fontWeight: '700', color: '#14213c' },
  customer: { fontSize: 18, fontWeight: '700' }, address: { color: '#64748b', lineHeight: 21 }, note: { color: '#64748b', lineHeight: 19 },
  message: { color: '#1676ff', lineHeight: 19 }, in: { padding: 15, backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#dce5e2' },
  b: { backgroundColor: C, borderRadius: 10, padding: 16, alignItems: 'center' }, bt: { color: 'white', fontWeight: '700' },
  secondary: { backgroundColor: '#fff', borderWidth: 1, borderColor: C }, secondaryText: { color: C },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, choice: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, borderColor: '#dce5e2', backgroundColor: '#fff' },
  choiceText: { color: '#475569', fontWeight: '700', fontSize: 12 }, selected: { backgroundColor: C, borderColor: C },
  tabs: { flexDirection: 'row', justifyContent: 'space-between' }, tab: { textTransform: 'capitalize', fontWeight: '700' },
  job: { backgroundColor: '#fff', padding: 16, borderRadius: 12, marginVertical: 6, gap: 5, borderWidth: 1, borderColor: '#e5efeb' },
  jobTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }, jobCode: { fontWeight: '800' }, locationDot: { color: C },
  openMap: { color: '#087a5d', fontWeight: '700', marginTop: 4 },
  mapWrap: { height: 240, borderRadius: 18, overflow: 'hidden', backgroundColor: '#dbeafe', borderWidth: 1, borderColor: '#dbe5e2' },
  map: { flex: 1 }, mapNotice: { position: 'absolute', left: 12, right: 12, bottom: 12, backgroundColor: '#fff', padding: 10, borderRadius: 10 },
  mapNoticeText: { fontSize: 12, color: '#475569' }
});
