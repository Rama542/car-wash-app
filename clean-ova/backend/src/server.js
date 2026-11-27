import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import auth from './routes/authRoutes.js';
import booking from './routes/bookingRoutes.js';
import staff from './routes/staffRoutes.js';
import admin from './routes/adminRoutes.js';
import payments from './routes/paymentRoutes.js';
import paymentWebhooks from './routes/paymentWebhookRoutes.js';
import { startPaymentReconciler } from './payments/reconciler.js';

const app = express();
const liveMode = process.env.LIVE_MODE === 'true' || process.env.NODE_ENV === 'production';
const allowedOrigins = (process.env.CLIENT_ORIGINS || 'http://localhost:5173').split(',').map(origin => origin.trim()).filter(Boolean);
app.set('trust proxy', process.env.TRUST_PROXY || (liveMode ? 1 : false));
app.use(helmet());
app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use('/api', paymentWebhooks);
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_MAX) || 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait and try again.' }
}));
app.get('/health', (_, res) => res.json({
  ok: true,
  paymentMode: process.env.PAYMENT_MODE || 'sandbox',
  liveMode,
  sampleDataEnabled: !liveMode && process.env.SAMPLE_DATA_ENABLED === 'true'
}));
app.use('/api/auth', auth);
app.use('/api', booking);
app.use('/api', payments);
app.use('/api/staff', staff);
app.use('/api/admin', admin);
app.use((_, res) => res.status(404).json({ error: 'Not found' }));
app.use((error, _, res, __) => {
  console.error(error);
  const status = Number(error.status) || 500;
  res.status(status).json({ error: status >= 500 && process.env.NODE_ENV === 'production' ? 'Unexpected server error' : error.message });
});
app.listen(process.env.PORT || 5000, () => {
  console.log(`Clean Ova API listening on ${process.env.PORT || 5000}`);
  startPaymentReconciler();
});
