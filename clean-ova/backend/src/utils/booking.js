import crypto from 'crypto';
export const otp=()=>crypto.randomInt(1000,10000).toString();
export const code=()=>`BK-${Date.now().toString().slice(-7)}${crypto.randomInt(10,99)}`;
export const paymentSignature=(order,payment)=>crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(`${order}|${payment}`).digest('hex');
