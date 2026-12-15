import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import session from './sessionSlice.js';
import ui from './uiSlice.js';
import booking from './bookingSlice.js';
import checkout from './checkoutSlice.js';
import { customerApi } from './customerApi.js';

export const reducer = { session, ui, booking, checkout, [customerApi.reducerPath]: customerApi.reducer };

export const makeStore = preloadedState => {
  const store = configureStore({
    reducer,
    preloadedState,
    middleware: getDefault => getDefault().concat(customerApi.middleware)
  });
  setupListeners(store.dispatch);
  return store;
};

export const store = makeStore();
