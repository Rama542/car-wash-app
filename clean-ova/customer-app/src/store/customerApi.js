import { createApi } from '@reduxjs/toolkit/query/react';
import { api } from '../services/api.js';
import { axiosBaseQuery } from './baseQuery.js';

const badResponse = () => Object.assign(new Error('Unexpected response from server'), { code: 'ERR_BAD_RESPONSE' });
const id = value => encodeURIComponent(String(value));

/**
 * Every server call the customer app makes. Pricing is cached for 10 minutes,
 * so moving back and forth through the booking steps does not refetch it, and
 * identical requests made at the same moment are merged into one.
 */
export const customerApi = createApi({
  reducerPath: 'customerApi',
  baseQuery: axiosBaseQuery(api),
  tagTypes: ['History'],
  endpoints: build => ({
    getPricing: build.query({
      query: () => ({ url: '/get-pricing' }),
      transformResponse: data => (Array.isArray(data) ? data : []),
      keepUnusedDataFor: 600
    }),
    getPaymentHistory: build.query({
      query: () => ({ url: '/payments/history' }),
      transformResponse: data => (Array.isArray(data) ? data.filter(item => item?.id) : []),
      providesTags: ['History']
    }),
    getReceipt: build.query({ query: paymentId => ({ url: `/payments/${id(paymentId)}/receipt` }) }),
    verifyPhoneToken: build.mutation({ query: firebaseIdToken => ({ url: '/auth/verify-phone-token', method: 'post', data: { firebase_id_token: firebaseIdToken } }) }),
    checkPincode: build.mutation({ query: pincode => ({ url: '/check-pincode', method: 'post', data: { pincode } }) }),
    checkSlot: build.mutation({ query: body => ({ url: '/check-slot-availability', method: 'post', data: body }) }),
    validateCoupon: build.mutation({ query: body => ({ url: '/coupons/validate', method: 'post', data: body }) }),
    createPayment: build.mutation({
      query: ({ body, idempotencyKey }) => ({ url: '/payments/create', method: 'post', data: body, headers: { 'Idempotency-Key': idempotencyKey } }),
      invalidatesTags: ['History']
    }),
    verifyPayment: build.mutation({ query: paymentId => ({ url: `/payments/${id(paymentId)}/verify`, method: 'post' }), invalidatesTags: ['History'] }),
    deleteAccount: build.mutation({ query: () => ({ url: '/auth/account', method: 'delete' }) }),
    launchPayment: build.mutation({ query: ({ paymentId, appHint }) => ({ url: `/payments/${id(paymentId)}/launch`, method: 'post', data: { app_hint: appHint } }) })
  })
});

export { badResponse };
export const { useGetPricingQuery, useGetPaymentHistoryQuery } = customerApi;
