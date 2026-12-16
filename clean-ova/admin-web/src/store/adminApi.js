import { createApi } from '@reduxjs/toolkit/query/react';
import axios from 'axios';
import { api, HEALTH_URL } from '../api.js';

/** Sends requests through the shared axios client; errors are stored as plain objects errorText() can read. */
const axiosBaseQuery = async ({ url, method = 'get', data, params }) => {
  try {
    const result = await api.request({ url, method, data, params });
    return { data: result.data };
  } catch (error) {
    return { error: { message: String(error?.message || ''), response: error?.response ? { status: error.response.status, data: error.response.data ?? null } : null } };
  }
};

const id = value => encodeURIComponent(String(value));

/**
 * Every call the owner dashboard makes. Each list is tagged; an action only
 * refreshes the lists it changed (assigning a washer refreshes bookings and
 * staff, not payments or coupons). Lists also refresh when the tab regains focus.
 */
export const adminApi = createApi({
  reducerPath: 'adminApi',
  baseQuery: axiosBaseQuery,
  tagTypes: ['Bookings', 'Staff', 'Pricing', 'Payments', 'Coupons', 'Areas'],
  refetchOnFocus: true,
  refetchOnReconnect: true,
  endpoints: build => ({
    firebaseLogin: build.mutation({ query: firebaseIdToken => ({ url: '/auth/firebase', method: 'post', data: { firebase_id_token: firebaseIdToken, app_role: 'admin' } }) }),

    // dashboard data
    getBookings: build.query({
      query: ({ invalidOnly = false } = {}) => ({ url: '/admin/bookings', params: { limit: 500, ...(invalidOnly ? { car_details: 'invalid' } : {}) } }),
      providesTags: ['Bookings']
    }),
    getStaff: build.query({ query: () => ({ url: '/admin/staff' }), providesTags: ['Staff'] }),
    getDuplicates: build.query({ query: () => ({ url: '/admin/staff/duplicates' }), providesTags: ['Staff'] }),
    getPricing: build.query({ query: () => ({ url: '/get-pricing' }), providesTags: ['Pricing'] }),
    getPayments: build.query({ query: () => ({ url: '/admin/payments' }), providesTags: ['Payments'] }),
    getPaymentSummary: build.query({ query: () => ({ url: '/admin/payments/summary' }), providesTags: ['Payments'] }),
    getHealth: build.query({
      // The health check is public and lives outside /api; a failure just hides the badge.
      queryFn: async () => { try { return { data: (await axios.get(HEALTH_URL)).data }; } catch { return { data: null }; } }
    }),

    // actions
    assignStaff: build.mutation({ query: body => ({ url: '/admin/assign-staff', method: 'post', data: body }), invalidatesTags: ['Bookings', 'Staff'] }),
    refundPayment: build.mutation({ query: ({ paymentId, ...body }) => ({ url: `/admin/payments/${id(paymentId)}/refund`, method: 'post', data: body }), invalidatesTags: ['Payments', 'Bookings'] }),
    runReconciliation: build.mutation({ query: () => ({ url: '/admin/payments/reconciliation', params: { run: true } }), invalidatesTags: ['Payments', 'Bookings'] }),
    setStaffStatus: build.mutation({ query: body => ({ url: '/admin/staff/status', method: 'post', data: body }), invalidatesTags: ['Staff', 'Bookings'] }),
    reservePhones: build.mutation({ query: () => ({ url: '/admin/staff/reserve-phones', method: 'post', data: {} }), invalidatesTags: ['Staff'] }),
    mergeStaff: build.mutation({ query: body => ({ url: '/admin/staff/merge', method: 'post', data: body }), invalidatesTags: ['Staff', 'Bookings'] }),
    getServiceAreas: build.query({ query: () => ({ url: '/admin/service-areas' }), providesTags: ['Areas'] }),
    saveServiceArea: build.mutation({ query: body => ({ url: '/admin/service-areas', method: 'post', data: body }), invalidatesTags: ['Areas'] }),
    updatePrice: build.mutation({ query: body => ({ url: '/admin/pricing', method: 'post', data: body }), invalidatesTags: ['Pricing'] }),

    // coupons
    getCoupons: build.query({
      query: ({ status, q, offset, limit }) => ({ url: '/admin/coupons', params: { envelope: 1, status, q: q || undefined, limit, offset } }),
      providesTags: ['Coupons']
    }),
    getCouponRedemptions: build.query({
      query: ({ couponId, offset }) => ({ url: `/admin/coupons/${id(couponId)}/redemptions`, params: { limit: 50, offset } }),
      providesTags: ['Coupons']
    }),
    generateCouponCode: build.mutation({ query: prefix => ({ url: '/admin/coupons/generate-code', method: 'post', data: { prefix } }) }),
    createCoupon: build.mutation({ query: body => ({ url: '/admin/coupons', method: 'post', data: body }), invalidatesTags: ['Coupons'] }),
    updateCoupon: build.mutation({ query: ({ couponId, ...body }) => ({ url: `/admin/coupons/${id(couponId)}`, method: 'patch', data: body }), invalidatesTags: ['Coupons'] }),
    bulkCreateCoupons: build.mutation({ query: body => ({ url: '/admin/coupons/bulk', method: 'post', data: body }), invalidatesTags: ['Coupons'] }),
    setCouponActive: build.mutation({ query: ({ couponId, active }) => ({ url: `/admin/coupons/${id(couponId)}/status`, method: 'post', data: { is_active: active } }), invalidatesTags: ['Coupons'] }),
    expireCoupon: build.mutation({ query: couponId => ({ url: `/admin/coupons/${id(couponId)}/expire`, method: 'post', data: {} }), invalidatesTags: ['Coupons'] }),
    deleteCoupon: build.mutation({ query: couponId => ({ url: `/admin/coupons/${id(couponId)}`, method: 'delete' }), invalidatesTags: ['Coupons'] })
  })
});

export const {
  useFirebaseLoginMutation,
  useGetBookingsQuery, useGetStaffQuery, useGetDuplicatesQuery, useGetPricingQuery, useGetPaymentsQuery, useGetPaymentSummaryQuery, useGetHealthQuery,
  useAssignStaffMutation, useRefundPaymentMutation, useRunReconciliationMutation, useSetStaffStatusMutation, useReservePhonesMutation, useMergeStaffMutation, useUpdatePriceMutation,
  useGetServiceAreasQuery, useSaveServiceAreaMutation,
  useGetCouponsQuery, useGetCouponRedemptionsQuery, useGenerateCouponCodeMutation, useCreateCouponMutation, useUpdateCouponMutation, useBulkCreateCouponsMutation,
  useSetCouponActiveMutation, useExpireCouponMutation, useDeleteCouponMutation
} = adminApi;
