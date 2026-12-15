import { createSlice } from '@reduxjs/toolkit';
import { bookingOpened, goHome, paymentUpdated, restartPayment, sessionEnded } from './actions.js';

const clear = state => { state.payment = null; };

const checkoutSlice = createSlice({
  name: 'checkout',
  initialState: { payment: null, paymentMethod: 'intent' },
  reducers: {
    paymentStarted: (state, { payload }) => { state.payment = payload; state.paymentMethod = 'intent'; },
    paymentMethodChosen: (state, { payload }) => { state.paymentMethod = payload; }
  },
  extraReducers: builder => {
    builder.addCase(paymentUpdated, (state, { payload }) => { if (payload?.id) state.payment = payload; });
    builder.addCase(bookingOpened, (state, { payload }) => { if (payload?.booking && payload?.summary) state.payment = payload; });
    builder.addCase(goHome, clear);
    builder.addCase(restartPayment, clear);
    builder.addCase(sessionEnded, clear);
  }
});

export const { paymentStarted, paymentMethodChosen } = checkoutSlice.actions;
export default checkoutSlice.reducer;
