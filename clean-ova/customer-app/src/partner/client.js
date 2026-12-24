import { createClient } from '../services/api.js';

/** The washer side's own API client: its token and "session ended" handler are separate from the car-owner side. */
export const { api, onUnauthorized } = createClient();
