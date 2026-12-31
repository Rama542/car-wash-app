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
    devTools: typeof __DEV__ !== 'undefined' && __DEV__,
    // The dev-only state checks warn after 32 ms; slow phones and emulators pass that easily, so allow 200 ms.
    middleware: getDefault => getDefault({ serializableCheck: { warnAfter: 200 }, immutableCheck: { warnAfter: 200 } }).concat(customerApi.middleware)
  });
  setupListeners(store.dispatch);
  return store;
};

export const store = makeStore();
