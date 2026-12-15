import { createSlice } from '@reduxjs/toolkit';
import { sessionEnded, signedOut } from './actions.js';

const initialState = { signedIn: false, phone: '', otpCode: '', verificationId: '' };

const sessionSlice = createSlice({
  name: 'session',
  initialState,
  reducers: {
    signedIn: state => { state.signedIn = true; state.verificationId = ''; state.otpCode = ''; },
    phoneChanged: (state, { payload }) => { state.phone = String(payload).replace(/\D/g, '').slice(0, 10); },
    otpChanged: (state, { payload }) => { state.otpCode = String(payload).replace(/\D/g, '').slice(0, 6); },
    otpSent: (state, { payload }) => { state.verificationId = payload; },
    numberReset: state => { state.verificationId = ''; state.otpCode = ''; }
  },
  extraReducers: builder => {
    builder.addCase(signedOut, state => { state.signedIn = false; });
    builder.addCase(sessionEnded, state => { state.signedIn = false; });
  }
});

export const { signedIn, phoneChanged, otpChanged, otpSent, numberReset } = sessionSlice.actions;
export default sessionSlice.reducer;
