// Booking days and slots, in India time (the server applies the same rules).
export const ALL_SLOTS = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30', '15:00', '15:30', '16:00'];
export const BOOKING_DAYS = 7; // today plus the next 6 days (the server allows up to 30)

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "YYYY-MM-DD" in India for today plus `offset` days. */
export const indiaDate = (offset = 0, now = Date.now()) => new Date(now + IST_OFFSET_MS + offset * DAY_MS).toISOString().slice(0, 10);

/** Slots on `date` that have not started yet. Only today loses its past slots. */
export function slotsFor(date, now = Date.now()) {
  if (date !== indiaDate(0, now)) return ALL_SLOTS;
  const time = new Date(now + IST_OFFSET_MS).toISOString().slice(11, 16);
  return ALL_SLOTS.filter(slot => slot > time);
}

/** "Today", "Tomorrow" or "Wed 17 Dec". */
export function dayLabel(date, now = Date.now()) {
  if (date === indiaDate(0, now)) return 'Today';
  if (date === indiaDate(1, now)) return 'Tomorrow';
  const day = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
}

/** The days a customer can pick from; a day with no slots left (today, late evening) is left out. */
export function bookingDays(now = Date.now()) {
  return Array.from({ length: BOOKING_DAYS }, (_, offset) => indiaDate(offset, now))
    .filter(date => slotsFor(date, now).length)
    .map(date => ({ date, label: dayLabel(date, now) }));
}
