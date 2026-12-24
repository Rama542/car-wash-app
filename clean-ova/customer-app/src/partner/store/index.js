import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { reducers } from './slices.js';
import { partnerApi } from './partnerApi.js';

export const makeStore = preloadedState => {
  const store = configureStore({
    reducer: { ...reducers, [partnerApi.reducerPath]: partnerApi.reducer },
    preloadedState,
    // The dev-only state checks warn after 32 ms; slow phones and emulators pass that easily, so allow 200 ms.
    middleware: getDefault => getDefault({ serializableCheck: { warnAfter: 200 }, immutableCheck: { warnAfter: 200 } }).concat(partnerApi.middleware)
  });
  setupListeners(store.dispatch);
  return store;
};

export const store = makeStore();
