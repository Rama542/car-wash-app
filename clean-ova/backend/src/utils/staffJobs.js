// Washers only ever see paid, confirmed bookings.
export const STAFF_JOBS_SELECT = `
  SELECT b.id, b.booking_code, b.car_type, b.car_model, b.registration_plate, b.service_type,
         b.address, b.pincode, b.booking_date, b.time_slot, b.customer_lat, b.customer_lng,
         b.job_status, b.payment_status, b.booking_state, u.name AS customer_name, COALESCE(b.contact_phone, u.phone) AS customer_phone,
         COALESCE(JSON_LENGTH(b.before_photos), 0) AS before_photo_count
  FROM bookings b JOIN users u ON u.id=b.user_id
`;
export const STAFF_JOBS_CONFIRMED = "b.booking_state='confirmed'";
