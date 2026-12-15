import { createSlice } from '@reduxjs/toolkit';
import { bookingOpened, goHome, paymentUpdated, restartPayment, sessionEnded } from './actions.js';

// The screen a payment status leads to. Statuses not listed keep the current screen.
export const SCREEN_FOR_STATUS = { SUCCESS: 'success', FAILED: 'failed', EXPIRED: 'expired', REFUND_PENDING: 'refund', REFUNDED: 'refund' };
const OPEN_STATUSES = ['CREATED', 'PENDING', 'VERIFYING'];

const uiSlice = createSlice({
  name: 'ui',
  initialState: { screen: 'welcome', busy: false },
  reducers: {
    screenChanged: (state, { payload }) => { state.screen = payload; },
    busyChanged: (state, { payload }) => { state.busy = Boolean(payload); }
  },
  extraReducers: builder => {
    builder.addCase(goHome, state => { state.screen = 'welcome'; });
    builder.addCase(restartPayment, state => { state.screen = 'slot'; });
    builder.addCase(sessionEnded, state => { state.screen = 'login'; });
    builder.addCase(paymentUpdated, (state, { payload }) => {
      if (payload?.id && SCREEN_FOR_STATUS[payload.status]) state.screen = SCREEN_FOR_STATUS[payload.status];
    });
    builder.addCase(bookingOpened, (state, { payload }) => {
      if (!payload?.booking || !payload?.summary) return;
      if (OPEN_STATUSES.includes(payload.status)) state.screen = 'payment';
      else if (SCREEN_FOR_STATUS[payload.status]) state.screen = SCREEN_FOR_STATUS[payload.status];
    });
  }
});

export const { screenChanged, busyChanged } = uiSlice.actions;
export default uiSlice.reducer;
