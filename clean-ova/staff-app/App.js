import React, { useEffect, useRef } from 'react';
import { Provider, useDispatch, useSelector, useStore } from 'react-redux';
import { Alert, FlatList, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import * as Location from 'expo-location';
import Constants from 'expo-constants';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PhoneAuthProvider, getIdToken, signInWithCredential } from 'firebase/auth';
import { app, auth, describeFirebaseError, AUTH_EMULATOR, emulatorVerifier } from './src/services/firebase';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import FirebaseRecaptchaVerifierModal from './src/components/FirebaseRecaptchaVerifierModal';
import { api, errorMessage, onUnauthorized } from './src/services/api';
import { clearToken, loadToken, saveToken } from './src/services/session';
import { store } from './src/store';
import { authHeaders, staffApi, useGetJobsQuery } from './src/store/staffApi';
import { authForm, MAX_PHOTOS, signedIn, signedOut, work } from './src/store/slices';

const C = '#11a683';
const DEFAULT_REGION = { latitude: 12.9716, longitude: 77.5946, latitudeDelta: 0.08, longitudeDelta: 0.08 };
const TOKEN_KEY = 'clean-ova-staff-token';
const PROFILE_KEY = 'clean-ova-staff-profile';
const PHOTO_MAX_WIDTH = 1600;
const UPLOAD_TIMEOUT_MS = 120000;
const isNetworkFailure = error => !error?.response && error?.code !== 'ERR_BAD_RESPONSE';
// Shrinks a camera photo (often 5-15 MB) to a ~300-600 KB JPEG before upload; falls back to the original.
async function compressPhoto(asset) {
  try {
    const context = ImageManipulator.manipulate(asset.uri);
    if ((asset.width || 0) > PHOTO_MAX_WIDTH) context.resize({ width: PHOTO_MAX_WIDTH });
    const image = await context.renderAsync();
    const result = await image.saveAsync({ compress: 0.6, format: SaveFormat.JPEG });
    return { uri: result.uri, width: result.width, height: result.height };
  } catch { return { uri: asset.uri, width: asset.width, height: asset.height }; }
}

const TAB_LABELS = { upcoming: 'Upcoming', in_progress: 'In progress', completed: 'Completed' };
const B = ({ title, onPress, disabled, secondary }) => <Pressable style={[s.b, secondary && s.secondary, disabled && { opacity: 0.4 }]} disabled={disabled} onPress={onPress}><Text style={[s.bt, secondary && s.secondaryText]}>{title}</Text></Pressable>;

// Android's Google map crashes the app when the build has no Maps API key, so show the address instead.
const MAPS_READY = Platform.OS !== 'android' || Boolean(Constants.expoConfig?.android?.config?.googleMaps?.apiKey);

function JobMap({ job, staffLocation }) {
  if (!MAPS_READY) return <View style={s.mapCard}><Text style={s.mapNoticeText}>Customer address: {job.address || 'not given'}. Tap Navigate to open directions in Google Maps.</Text></View>;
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

function Main() {
  const dispatch = useDispatch();
  const store = useStore();
  const fresh = () => store.getState();
  const recaptcha = useRef(null);
  const { token, profile } = useSelector(state => state.session);
  const form = useSelector(state => state.authForm);
  const { tab, job, phase, photos, otp, otpError, otpBusy, uploading, staffLocation } = useSelector(state => state.work);
  const { data: jobs = [] } = useGetJobsQuery(tab, { skip: !token });
  const { mode: authMode, phone: authPhone, code: authCode, verificationId, name: regName, email: regEmail, area: regArea, vehicle: regVehicle, message: authMessage, busy } = form;
  const setBusy = value => dispatch(authForm.busyChanged(value));
  const setField = field => value => dispatch(authForm.fieldChanged({ field, value }));
  /** Runs one API call; its result is returned, not kept in the store. Errors are thrown. */
  const call = (endpoint, arg) => dispatch(staffApi.endpoints[endpoint].initiate(arg, { track: false })).unwrap();
  // Blocks a second tap while a network action runs (state updates are too slow for fast double taps).
  const inFlight = useRef(false);
  const once = action => async (...args) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { return await action(...args); } catch (error) { Alert.alert('Clean Ova Partner', errorMessage(error)); } finally { inFlight.current = false; }
  };
  // Set when the "after" photos are stored but completing the job failed, so a retry does not upload them twice.
  const afterUploadedFor = useRef(null);

  const signOut = async () => {
    dispatch(signedOut()); dispatch(staffApi.util.resetApiState());
    await Promise.allSettled([clearToken(TOKEN_KEY), AsyncStorage.removeItem(PROFILE_KEY), auth.signOut()]);
  };
  // Play Store and App Store rule: washers can delete their account inside the app.
  const removeAccount = once(async () => {
    await call('deleteAccount');
    await signOut();
    Alert.alert('Clean Ova Partner', 'Your partner account and personal details have been deleted. Records of past jobs are kept without your name or phone number.');
  });
  const confirmDeleteAccount = () => Alert.alert(
    'Delete your partner account?',
    'This removes your name, phone number, email and location. It cannot be undone. Jobs still assigned to you must be reassigned by the owner first.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete account', style: 'destructive', onPress: removeAccount }]
  );
  // Any 401 on an authenticated call means the session is gone: sign out once and say so.
  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;
  useEffect(() => {
    let alerted = false;
    onUnauthorized(() => {
      signOutRef.current();
      if (!alerted) { alerted = true; Alert.alert('Signed out', 'Your session has ended. Please sign in again.', [{ text: 'OK', onPress: () => { alerted = false; } }]); }
    });
    return () => onUnauthorized(null);
  }, []);

  /** Shows a tab and fetches its jobs fresh. The list on screen reads the same cache. */
  const load = async (nextTab = fresh().work.tab) => {
    try {
      dispatch(work.tabChanged(nextTab));
      await dispatch(staffApi.endpoints.getJobs.initiate(nextTab, { subscribe: false, forceRefetch: true })).unwrap();
    } catch (error) {
      if (!error?.sessionExpired) Alert.alert('Could not load jobs', errorMessage(error));
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const [savedToken, savedProfile] = await Promise.all([loadToken(TOKEN_KEY), AsyncStorage.getItem(PROFILE_KEY).catch(() => null)]);
        if (!savedToken) return;
        let parsed = null;
        try { parsed = savedProfile ? JSON.parse(savedProfile) : null; } catch {}
        dispatch(signedIn({ token: savedToken, profile: parsed }));
        await load('upcoming');
      } catch { await Promise.allSettled([clearToken(TOKEN_KEY), AsyncStorage.removeItem(PROFILE_KEY)]); }
    })();
  }, []);

  const recordLocation = async location => {
    const point = { latitude: location.coords.latitude, longitude: location.coords.longitude };
    dispatch(work.locationFound(point));
    try { await call('postLocation', point); } catch {}
  };

  const requestLocation = async () => {
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        return Alert.alert('Location permission needed', 'Allow location so the customer can see your arrival progress.', permission.canAskAgain === false
          ? [{ text: 'Not now', style: 'cancel' }, { text: 'Open settings', onPress: () => Linking.openSettings().catch(() => {}) }]
          : undefined);
      }
      const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      await recordLocation(location);
    } catch {
      Alert.alert('Location unavailable', 'Turn on location (GPS) and try again. You can still navigate using the address.');
    }
  };

  useEffect(() => {
    let subscription;
    let cancelled = false;
    if (!job || !token) return undefined;
    (async () => {
      try {
        const permission = await Location.getForegroundPermissionsAsync();
        if (cancelled || permission.status !== 'granted') return;
        const initial = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled) return;
        await recordLocation(initial);
        const watcher = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 15000, distanceInterval: 20 }, location => { if (!cancelled) recordLocation(location); });
        // The job may have closed while the watcher was starting: stop it immediately instead of leaking it.
        if (cancelled) watcher.remove(); else subscription = watcher;
      } catch {}
    })();
    return () => { cancelled = true; subscription?.remove(); };
  }, [job?.id, token]);

  const phoneNumber = () => {
    const digits = String(authPhone).replace(/\D/g, '');
    const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    return /^[6-9]\d{9}$/.test(local) ? `+91${local}` : '';
  };

  const sendOtp = once(async () => {
    const number = phoneNumber();
    if (!number) return Alert.alert('Invalid phone', 'Enter a 10-digit Indian mobile number or a full +91 number.');
    if (authMode === 'register' && (!regName.trim() || !regArea.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(regEmail.trim()))) return Alert.alert('Missing details', 'Enter your full name, a valid email and your service area.');
    try {
      setBusy(true); dispatch(authForm.messageSet(''));
      const provider = new PhoneAuthProvider(auth);
      const id = await provider.verifyPhoneNumber(number, AUTH_EMULATOR ? emulatorVerifier : recaptcha.current);
      dispatch(authForm.otpSent({ verificationId: id, message: `OTP sent to ${number}. It may take a few seconds to arrive.` }));
    } catch (error) {
      dispatch(authForm.messageSet(describeFirebaseError(error)));
      if (!/cancel/i.test(String(error?.message))) Alert.alert('Could not send OTP', describeFirebaseError(error) || errorMessage(error));
    } finally { setBusy(false); }
  });

  const submitAuth = once(async () => {
    if (!verificationId || !/^\d{6}$/.test(authCode.trim())) return Alert.alert('Enter OTP', 'Enter the 6-digit OTP sent to your phone.');
    try {
      setBusy(true); dispatch(authForm.messageSet(''));
      const credential = PhoneAuthProvider.credential(verificationId, authCode.trim());
      const result = await signInWithCredential(auth, credential);
      const firebase_id_token = await getIdToken(result.user, true);
      if (authMode === 'register') {
        await call('registerWasher', {
          firebase_id_token,
          name: regName.trim(),
          phone: phoneNumber(),
          email: regEmail.trim() || undefined,
          area: regArea.trim(),
          vehicle: regVehicle
        });
        dispatch(authForm.registered());
        return;
      }
      const data = await call('firebaseLogin', firebase_id_token);
      if (!data?.token) throw new Error('Sign-in did not complete. Please try again.');
      await saveToken(TOKEN_KEY, data.token).catch(() => {});
      await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(data.profile || {})).catch(() => {});
      dispatch(signedIn({ token: data.token, profile: data.profile || null })); dispatch(authForm.signInCompleted());
      await load('upcoming');
    } catch (error) {
      const message = (error?.response || error?.isAxiosError ? errorMessage(error) : '') || describeFirebaseError(error) || errorMessage(error);
      dispatch(authForm.messageSet(message));
      Alert.alert(authMode === 'register' ? 'Registration failed' : 'Sign in failed', message);
    } finally { setBusy(false); }
  });

  const openJob = async item => {
    if (item.job_status === 'completed') return Alert.alert(item.booking_code, 'This job is already completed.');
    if (!item?.id) return;
    dispatch(work.jobOpened(item));
    if (item.job_status === 'in_progress') return;
    Alert.alert('New customer location', item.customer_lat && item.customer_lng ? 'Customer parking is ready on the map. Tap Navigate to start directions.' : 'Customer address is ready. Tap Navigate to open directions.');
    await requestLocation().catch(() => {});
  };

  const navigate = () => {
    const hasCoordinates = Number.isFinite(Number(job.customer_lat)) && Number.isFinite(Number(job.customer_lng));
    const destination = hasCoordinates ? `${Number(job.customer_lat)},${Number(job.customer_lng)}` : encodeURIComponent(String(job.address || ''));
    Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`).catch(() => Alert.alert('Maps unavailable', 'Google Maps could not be opened on this device.'));
  };

  const start = once(async () => {
    if (!/^\d{4}$/.test(otp)) {
      dispatch(work.otpErrorSet('Enter the 4-digit Start OTP shown to the customer.'));
      return;
    }
    try {
      dispatch(work.otpBusyChanged(true));
      dispatch(work.otpErrorSet(''));
      const data = await call('verifyStartOtp', { bookingId: job.id, otp });
      if (!data?.success) throw new Error(data?.error || 'The OTP was not accepted.');
      dispatch(work.washStarted());
    } catch (error) {
      if (error?.sessionExpired) return;
      const message = errorMessage(error);
      dispatch(work.otpErrorSet(message));
      Alert.alert('Start OTP not accepted', message);
    } finally { dispatch(work.otpBusyChanged(false)); }
  });

  // Android may close the app while the camera is open (common on phones low on memory). The photo
  // is then handed back on the next start; add it so the washer does not have to shoot it again.
  const recoveredPhoto = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'android' || !job || !['before', 'after'].includes(phase) || recoveredPhoto.current) return;
    recoveredPhoto.current = true;
    ImagePicker.getPendingResultAsync().then(async result => {
      const asset = result && !result.canceled && result.assets?.[0];
      if (asset?.uri) dispatch(work.photoAdded(await compressPhoto(asset)));
    }).catch(() => {});
  }, [job?.id, phase]);

  const photo = once(async () => {
    if (photos.length >= MAX_PHOTOS) return Alert.alert('Photo limit', `You can upload up to ${MAX_PHOTOS} photos at a time.`);
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      return Alert.alert('Camera permission needed', 'Allow camera access to capture inspection photos.', permission.canAskAgain === false
        ? [{ text: 'Not now', style: 'cancel' }, { text: 'Open settings', onPress: () => Linking.openSettings().catch(() => {}) }]
        : undefined);
    }
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
    if (result.canceled || !result.assets?.[0]?.uri) return;
    dispatch(work.photoAdded(await compressPhoto(result.assets[0])));
  });

  // Photos are sent as FormData, which does not belong in the store, so this call uses axios directly.
  const postPhotos = () => {
    const form = new FormData();
    form.append('booking_id', String(job.id));
    form.append('phase', phase);
    photos.forEach((item, index) => form.append('photos', { uri: item.uri, name: `${phase}-${index}.jpg`, type: 'image/jpeg' }));
    return api.post('/staff/upload-photos', form, { timeout: UPLOAD_TIMEOUT_MS, headers: { ...authHeaders(fresh().session.token), 'Content-Type': 'multipart/form-data' } });
  };

  const upload = once(async () => {
    if (photos.length < 4) return Alert.alert('Four required', `Capture at least four ${phase} photos.`);
    try {
      dispatch(work.uploadingChanged(true));
      const afterAlreadyStored = phase === 'after' && afterUploadedFor.current === job.id;
      if (!afterAlreadyStored) {
        // One automatic retry for a dropped mobile connection; server errors are shown immediately.
        try { await postPhotos(); } catch (error) { if (!isNetworkFailure(error)) throw error; await postPhotos(); }
      }
      if (phase === 'before') { dispatch(work.beforePhotosSaved()); return; }
      afterUploadedFor.current = job.id;
      await call('completeJob', job.id);
      afterUploadedFor.current = null;
      Alert.alert('Saved', 'Photos uploaded and job completed.');
      dispatch(work.jobClosed()); load('completed');
    } catch (error) {
      if (!error?.sessionExpired) Alert.alert('Upload failed', `${errorMessage(error)} Your photos are kept; tap upload again to retry.`);
    } finally { dispatch(work.uploadingChanged(false)); }
  });

  if (!token) return <SafeAreaView style={s.page}>
    <FirebaseRecaptchaVerifierModal ref={recaptcha} firebaseConfig={app.options} />
    <ScrollView contentContainerStyle={s.page}>
      <Text style={s.logo}>Clean Ova Partner</Text>
      <Text style={s.title}>{authMode === 'register' ? 'Washer registration' : 'Washer sign in'}</Text>
      <Text style={s.note}>{authMode === 'register' ? 'Register once with your mobile number. The owner approves new washers before jobs are assigned.' : 'Sign in with the same mobile number used for registration.'}</Text>
      {authMode === 'register' && <>
        <TextInput style={s.in} placeholder="Full name" value={regName} onChangeText={setField('name')} autoCapitalize="words" maxLength={120} />
        <TextInput style={s.in} placeholder="Email" value={regEmail} onChangeText={setField('email')} autoCapitalize="none" keyboardType="email-address" maxLength={254} />
        <TextInput style={s.in} placeholder="Service area, e.g. Whitefield" value={regArea} onChangeText={setField('area')} maxLength={100} />
        <View style={s.row}>{['scooter', 'bike', 'bicycle'].map(item => <Pressable key={item} onPress={() => setField('vehicle')(item)} style={[s.choice, regVehicle === item && s.selected]}><Text style={[s.choiceText, regVehicle === item && s.selectedText]}>{item.toUpperCase()}</Text></Pressable>)}</View>
      </>}
      <TextInput style={s.in} placeholder="Mobile number" value={authPhone} onChangeText={value => dispatch(authForm.phoneChanged(value))} keyboardType="phone-pad" maxLength={16} editable={!verificationId} />
      {!verificationId
        ? <B title="Send OTP" disabled={busy} onPress={sendOtp} />
        : <>
          <TextInput style={s.in} placeholder="6-digit OTP" value={authCode} onChangeText={value => dispatch(authForm.codeChanged(value))} keyboardType="number-pad" maxLength={6} />
          <B title={authMode === 'register' ? 'Register washer' : 'Verify and sign in'} disabled={busy} onPress={submitAuth} />
          <B secondary title="Change number" disabled={busy} onPress={() => dispatch(authForm.numberReset())} />
        </>}
      {authMessage ? <Text style={s.message}>{authMessage}</Text> : null}
      <B secondary title={authMode === 'register' ? 'Already registered? Sign in' : 'New washer? Register'} onPress={() => dispatch(authForm.modeToggled())} />
    </ScrollView>
  </SafeAreaView>;

  if (job && !phase) return <SafeAreaView style={s.full}><ScrollView contentContainerStyle={s.page}>
    <View style={s.jobTop}><Text style={s.logo}>Clean Ova Partner</Text><B secondary title="Back to jobs" onPress={() => dispatch(work.jobClosed())} /></View>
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
      <TextInput style={[s.in, s.otpInput]} placeholder="0000" keyboardType="number-pad" value={otp} onChangeText={value => dispatch(work.otpChanged(value))} maxLength={4} />
      {otpError ? <Text style={s.errorText}>{otpError}</Text> : null}
      <B title={otpBusy ? 'Verifying OTP…' : 'Verify and start wash'} disabled={otpBusy || otp.length !== 4} onPress={start} />
    </View>
  </ScrollView></SafeAreaView>;

  if (job) return <SafeAreaView style={s.page}>
    <Text style={s.title}>{phase === 'before' ? 'Before inspection' : 'After inspection'}</Text>
    <Text>{photos.length}/4 photos captured</Text>
    <B title="Capture photo" disabled={uploading || photos.length >= MAX_PHOTOS} onPress={photo} />
    <B title={uploading ? 'Uploading…' : phase === 'before' ? 'Upload before photos' : 'Upload & complete job'} disabled={uploading || photos.length < 4} onPress={upload} />
    <B secondary title="Back to jobs (progress is saved)" disabled={uploading} onPress={() => { dispatch(work.jobClosed()); load('in_progress'); }} />
  </SafeAreaView>;

  return <SafeAreaView style={s.full}><View style={s.page}>
    <View style={s.jobTop}><Text style={s.logo}>Clean Ova Partner</Text><B secondary title="Sign out" onPress={() => { signOut().catch(() => {}); }} /></View>
    {profile?.name ? <Text style={s.note}>{profile.name}{profile.area ? ` · ${profile.area}` : ''}</Text> : null}
    <Text style={s.deleteLink} onPress={confirmDeleteAccount}>Delete account</Text>
    <View style={s.tabs}>{['upcoming', 'in_progress', 'completed'].map(item => <Pressable key={item} onPress={() => load(item)}><Text style={[s.tab, tab === item && { color: C }]}>{TAB_LABELS[item]}</Text></Pressable>)}</View>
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
  customer: { fontSize: 18, fontWeight: '700' }, address: { color: '#64748b', lineHeight: 21 }, note: { color: '#64748b', lineHeight: 19 }, deleteLink: { color: '#c62828', fontWeight: '700', marginTop: 6 },
  message: { color: '#1676ff', lineHeight: 19 }, in: { padding: 15, backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#dce5e2' },
  b: { backgroundColor: C, borderRadius: 10, padding: 16, alignItems: 'center' }, bt: { color: 'white', fontWeight: '700' },
  secondary: { backgroundColor: '#fff', borderWidth: 1, borderColor: C }, secondaryText: { color: C },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, choice: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, borderColor: '#dce5e2', backgroundColor: '#fff' },
  choiceText: { color: '#475569', fontWeight: '700', fontSize: 12 }, selected: { backgroundColor: C, borderColor: C }, selectedText: { color: '#fff' },
  tabs: { flexDirection: 'row', justifyContent: 'space-between' }, tab: { textTransform: 'capitalize', fontWeight: '700' },
  job: { backgroundColor: '#fff', padding: 16, borderRadius: 12, marginVertical: 6, gap: 5, borderWidth: 1, borderColor: '#e5efeb' },
  jobTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }, jobCode: { fontWeight: '800' }, locationDot: { color: C },
  openMap: { color: '#087a5d', fontWeight: '700', marginTop: 4 },
  mapWrap: { height: 240, borderRadius: 18, overflow: 'hidden', backgroundColor: '#dbeafe', borderWidth: 1, borderColor: '#dbe5e2' },
  map: { flex: 1 }, mapNotice: { position: 'absolute', left: 12, right: 12, bottom: 12, backgroundColor: '#fff', padding: 10, borderRadius: 10 },
  mapCard: { backgroundColor: '#fff', padding: 14, borderRadius: 14, borderWidth: 1, borderColor: '#dbe5e2' },
  mapNoticeText: { fontSize: 12, color: '#475569' }
});

export default function App() {
  return <Provider store={store}><SafeAreaProvider><Main /></SafeAreaProvider></Provider>;
}
