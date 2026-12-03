import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { confirmBookingDevDemoOnly } from '../services/devDemoPaymentService.js';
import { asyncHandler } from '../utils/errors.js';

const router = express.Router();

router.use(authenticate);

// POST /api/dev/demo-pay — Strictly development-only booking confirmation for demos without Razorpay keys
router.post(
  '/demo-pay',
  asyncHandler(async (req, res) => {
    const { bookingId } = req.body || {};
    const booking = await confirmBookingDevDemoOnly({
      bookingId,
      userId: req.user.id,
    });

    res.json({
      success: true,
      devDemoOnly: true,
      message: 'Development-only demo payment simulated and booking confirmed',
      booking,
    });
  })
);

export default router;
