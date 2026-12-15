import crypto from 'crypto';
export const otp=()=>crypto.randomInt(1000,10000).toString();
// Booking codes are read aloud and typed, so the alphabet leaves out 0/O and 1/I.
// 10 random characters from 32 (256 % 32 === 0, so no bias): about 10^15 codes. The old
// timestamp-based code repeated when two bookings landed in the same millisecond.
const CODE_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const code=()=>`BK-${Array.from(crypto.randomBytes(10),byte=>CODE_ALPHABET[byte%32]).join('')}`;
export const paymentSignature=(order,payment)=>crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(`${order}|${payment}`).digest('hex');
