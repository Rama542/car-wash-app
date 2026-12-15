import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { reducers } from './slices.js';
import { staffApi } from './staffApi.js';

export const makeStore = preloadedState => {
  const store = configureStore({
    reducer: { ...reducers, [staffApi.reducerPath]: staffApi.reducer },
    preloadedState,
    middleware: getDefault => getDefault().concat(staffApi.middleware)
  });
  setupListeners(store.dispatch);
  return store;
};

export const store = makeStore();
