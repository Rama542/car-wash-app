export const STAFF_JOBS_SELECT = `
  SELECT b.id, b.booking_code, b.car_type, b.car_model, b.registration_plate, b.service_type,
         b.address, b.pincode, b.booking_date, b.time_slot, b.customer_lat, b.customer_lng,
         b.job_status, b.payment_status, b.booking_state, u.name AS customer_name, u.phone AS customer_phone
  FROM bookings b JOIN users u ON u.id=b.user_id
`;
