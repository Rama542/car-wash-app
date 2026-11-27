import express, { Router } from 'express';
import { paymentWebhook } from '../controllers/paymentController.js';

const router = Router();

// This must be mounted before express.json() so provider signatures are checked
// against exactly the bytes the provider sent.
router.post('/payments/webhooks/:provider', express.raw({ type: 'application/json', limit: '1mb' }), paymentWebhook);

export default router;
