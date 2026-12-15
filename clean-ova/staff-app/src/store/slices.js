import { createAction, createSlice } from '@reduxjs/toolkit';

export const MAX_PHOTOS = 8; // the server accepts at most 8 photos (8 MB each) per upload

/** The washer signed out, or the server ended the session (401). */
export const signedOut = createAction('app/signedOut');

/* ------------------------------ session ------------------------------ */

const sessionSlice = createSlice({
  name: 'session',
  initialState: { token: '', profile: null },
  reducers: {
    signedIn: (state, { payload: { token, profile = null } }) => { state.token = token; state.profile = profile; }
  },
  extraReducers: builder => builder.addCase(signedOut, state => { state.token = ''; state.profile = null; })
});

/* ------------------------------ sign-in and registration form ------------------------------ */

const authFormSlice = createSlice({
  name: 'authForm',
  initialState: { mode: 'signin', phone: '', code: '', verificationId: '', name: '', email: '', area: '', vehicle: 'bike', message: '', busy: false },
  reducers: {
    fieldChanged: (state, { payload: { field, value } }) => {
      if (!['name', 'email', 'area', 'vehicle'].includes(field)) return;
      state[field] = value;
    },
    phoneChanged: (state, { payload }) => { state.phone = String(payload).replace(/[^\d+ ]/g, '').slice(0, 16); },
    codeChanged: (state, { payload }) => { state.code = String(payload).replace(/\D/g, '').slice(0, 6); },
    otpSent: (state, { payload: { verificationId, message } }) => { state.verificationId = verificationId; state.message = message; },
    messageSet: (state, { payload }) => { state.message = payload || ''; },
    busyChanged: (state, { payload }) => { state.busy = Boolean(payload); },
    /** "Change number": back to entering the phone number. */
    numberReset: state => { state.verificationId = ''; state.code = ''; state.message = ''; },
    modeToggled: state => { state.mode = state.mode === 'register' ? 'signin' : 'register'; state.verificationId = ''; state.code = ''; state.message = ''; },
    registered: state => {
      state.mode = 'signin'; state.verificationId = ''; state.code = '';
      state.message = 'Registration received. The owner must approve your account before you can sign in.';
    },
    signInCompleted: state => { state.verificationId = ''; state.code = ''; }
  }
});

/* ------------------------------ jobs and the job in progress ------------------------------ */

const clearJob = state => { state.job = null; state.phase = null; state.photos = []; };

const workSlice = createSlice({
  name: 'work',
  initialState: { tab: 'upcoming', job: null, phase: null, photos: [], otp: '', otpError: '', otpBusy: false, uploading: false, staffLocation: null },
  reducers: {
    tabChanged: (state, { payload }) => { state.tab = payload; },
    /** Opens a job. A started job resumes at the photo step it reached (its start code was already verified). */
    jobOpened: (state, { payload: job }) => {
      state.photos = []; state.otp = ''; state.otpError = ''; state.job = job;
      state.phase = job.job_status === 'in_progress' ? (Number(job.before_photo_count) >= 4 ? 'after' : 'before') : null;
    },
    jobClosed: clearJob,
    otpChanged: (state, { payload }) => { state.otp = String(payload).replace(/\D/g, '').slice(0, 4); state.otpError = ''; },
    otpErrorSet: (state, { payload }) => { state.otpError = payload || ''; },
    otpBusyChanged: (state, { payload }) => { state.otpBusy = Boolean(payload); },
    washStarted: state => { state.phase = 'before'; state.photos = []; state.otp = ''; },
    photoAdded: (state, { payload }) => { if (state.photos.length < MAX_PHOTOS) state.photos.push(payload); },
    beforePhotosSaved: state => { state.phase = 'after'; state.photos = []; },
    uploadingChanged: (state, { payload }) => { state.uploading = Boolean(payload); },
    locationFound: (state, { payload }) => { state.staffLocation = payload; }
  },
  extraReducers: builder => builder.addCase(signedOut, clearJob)
});

export const { signedIn } = sessionSlice.actions;
export const authForm = authFormSlice.actions;
export const work = workSlice.actions;
export const reducers = { session: sessionSlice.reducer, authForm: authFormSlice.reducer, work: workSlice.reducer };
