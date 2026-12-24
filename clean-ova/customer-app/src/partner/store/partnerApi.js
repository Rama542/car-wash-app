import { createApi } from '@reduxjs/toolkit/query/react';
import { api } from '../client.js';
import { axiosBaseQuery } from '../../store/baseQuery.js';

/** Header for the signed-in washer, read from the store at request time. */
export const authHeaders = token => (token ? { Authorization: `Bearer ${token}` } : {});

/**
 * Every JSON call the partner app makes (photo uploads use FormData and go
 * through axios directly). Job lists are cached per tab, so switching tabs
 * shows the last list at once; starting or completing a job refreshes them.
 */
export const partnerApi = createApi({
  reducerPath: 'partnerApi',
  baseQuery: axiosBaseQuery(api, { getHeaders: state => authHeaders(state.session.token) }),
  tagTypes: ['Jobs'],
  keepUnusedDataFor: 120,
  endpoints: build => ({
    getJobs: build.query({
      query: tab => ({ url: '/staff/jobs', params: { status: tab } }),
      transformResponse: data => (Array.isArray(data) ? data.filter(item => item?.id != null) : []),
      providesTags: (result, error, tab) => [{ type: 'Jobs', id: tab }]
    }),
    firebaseLogin: build.mutation({ query: firebaseIdToken => ({ url: '/auth/firebase', method: 'post', data: { firebase_id_token: firebaseIdToken, app_role: 'staff' } }) }),
    registerWasher: build.mutation({ query: body => ({ url: '/staff/register', method: 'post', data: body }) }),
    verifyStartOtp: build.mutation({
      query: ({ bookingId, otp }) => ({ url: '/staff/verify-otp', method: 'post', data: { booking_id: bookingId, entered_otp: otp } }),
      invalidatesTags: ['Jobs']
    }),
    completeJob: build.mutation({
      query: bookingId => ({ url: '/staff/complete-job', method: 'post', data: { booking_id: bookingId, staff_remarks: 'Completed via partner app' } }),
      invalidatesTags: ['Jobs']
    }),
    deleteAccount: build.mutation({ query: () => ({ url: '/auth/account', method: 'delete' }) }),
    postLocation: build.mutation({ query: point => ({ url: '/staff/location', method: 'post', data: point }) })
  })
});

export const { useGetJobsQuery } = partnerApi;
