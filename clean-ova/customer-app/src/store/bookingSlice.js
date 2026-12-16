import { createSlice } from '@reduxjs/toolkit';
import { goHome, restartPayment, sessionEnded } from './actions.js';

const initialState = {
  // where
  pincode: '560067',
  address: '',
  contactPhone: '', // 10 digits; the washer calls this number on arrival
  area: null,
  position: null, // { latitude, longitude } when the customer allows location
  // what
  car: 'hatchback',
  carModel: '',
  otherModel: '',
  plate: '',
  carError: '',
  service: 'normal',
  // when (India date "YYYY-MM-DD"; chosen on the time screen)
  date: null,
  slot: null,
  slotError: '',
  checkingSlot: false,
  // bill (always priced by the server) and coupon
  bill: null,
  couponCode: '',
  couponNote: '',
  appliedCoupon: '',
  // one key per payment attempt, so a retried request cannot create a second payment
  idempotencyKey: null
};

// A priced bill and its coupon belong to one exact booking: any change to the booking drops them.
const dropBill = state => { state.bill = null; state.appliedCoupon = ''; state.couponNote = ''; state.idempotencyKey = null; };
const change = (state, key, value) => { if (state[key] !== value) { state[key] = value; dropBill(state); } };
const forgetCheckout = state => { dropBill(state); state.couponCode = ''; };

const bookingSlice = createSlice({
  name: 'booking',
  initialState,
  reducers: {
    pincodeChanged: (state, { payload }) => change(state, 'pincode', String(payload).replace(/\D/g, '').slice(0, 6)),
    addressChanged: (state, { payload }) => change(state, 'address', String(payload)),
    contactPhoneChanged: (state, { payload }) => change(state, 'contactPhone', String(payload).replace(/\D/g, '').slice(0, 10)),
    areaFound: (state, { payload }) => { state.area = payload ?? null; },
    positionFound: (state, { payload }) => { state.position = payload; },
    carChosen: (state, { payload }) => { change(state, 'car', payload); change(state, 'carModel', ''); change(state, 'otherModel', ''); state.carError = ''; },
    carModelChosen: (state, { payload }) => { change(state, 'carModel', payload); state.carError = ''; },
    otherModelChanged: (state, { payload }) => { change(state, 'otherModel', String(payload)); state.carError = ''; },
    plateChanged: (state, { payload }) => { change(state, 'plate', String(payload).toUpperCase()); state.carError = ''; state.slotError = ''; },
    carErrorSet: (state, { payload }) => { state.carError = payload || ''; },
    serviceChosen: (state, { payload }) => change(state, 'service', payload),
    dateChosen: (state, { payload }) => { change(state, 'date', payload); state.slotError = ''; },
    slotChosen: (state, { payload }) => { change(state, 'slot', payload); state.slotError = ''; },
    slotCleared: state => change(state, 'slot', null),
    slotErrorSet: (state, { payload }) => { state.slotError = payload || ''; },
    slotCheckChanged: (state, { payload }) => { state.checkingSlot = Boolean(payload); },
    couponCodeChanged: (state, { payload }) => { state.couponCode = String(payload).toUpperCase().replace(/[^A-Z0-9-]/g, ''); state.couponNote = ''; },
    couponCodeCleared: state => { state.couponCode = ''; },
    couponNoteSet: (state, { payload }) => { state.couponNote = payload || ''; },
    /** A new bill is being priced: earlier messages and the old payment key no longer apply. */
    billRequested: state => { state.couponNote = ''; state.idempotencyKey = null; },
    billLoaded: (state, { payload: { summary, appliedCoupon = '', note } }) => {
      state.bill = summary; state.appliedCoupon = appliedCoupon;
      if (note !== undefined) state.couponNote = note;
    },
    billReset: forgetCheckout,
    idempotencyKeySet: (state, { payload }) => { state.idempotencyKey ||= payload; }
  },
  extraReducers: builder => {
    builder.addCase(goHome, forgetCheckout);
    builder.addCase(restartPayment, forgetCheckout);
    builder.addCase(sessionEnded, forgetCheckout);
  }
});

export const {
  pincodeChanged, addressChanged, contactPhoneChanged, areaFound, positionFound, carChosen, carModelChosen, otherModelChanged, plateChanged, carErrorSet,
  serviceChosen, dateChosen, slotChosen, slotCleared, slotErrorSet, slotCheckChanged,
  couponCodeChanged, couponCodeCleared, couponNoteSet, billRequested, billLoaded, billReset, idempotencyKeySet
} = bookingSlice.actions;
export default bookingSlice.reducer;
