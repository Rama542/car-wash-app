import { createAction } from '@reduxjs/toolkit';

// Actions that several slices respond to.

/** Back to the welcome screen; forgets the payment, bill and coupon in progress. */
export const goHome = createAction('app/goHome');
/** Start the payment again from the time-slot step. */
export const restartPayment = createAction('app/restartPayment');
/** The server rejected the saved session (401): clear everything and show sign-in. */
export const sessionEnded = createAction('app/sessionEnded');
/** The customer signed out. */
export const signedOut = createAction('app/signedOut');
/** A payment came back from the server (create, verify or from the bookings list). */
export const paymentUpdated = createAction('checkout/paymentUpdated');
/** The customer tapped a booking in My bookings. */
export const bookingOpened = createAction('checkout/bookingOpened');
