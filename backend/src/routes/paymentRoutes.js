import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  createRazorpayOrder,
  recordClientPaymentFailure,
  verifyAndConfirmPayment,
} from '../services/paymentService.js';
import { asyncHandler } from '../utils/errors.js';

const router = express.Router();

router.use(authenticate);

// POST /api/payments/create-order
router.post(
  '/create-order',
  asyncHandler(async (req, res) => {
    const { bookingId } = req.body || {};
    const order = await createRazorpayOrder({
      bookingId,
      userId: req.user.id,
    });

    res.status(201).json({
      success: true,
      order,
    });
  })
);

// POST /api/payments/verify
router.post(
  '/verify',
  asyncHandler(async (req, res) => {
    const { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};

    const result = await verifyAndConfirmPayment({
      bookingId,
      userId: req.user.id,
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
    });

    res.json({
      success: true,
      message: 'Payment verified and booking confirmed',
      booking: result.booking,
      payment: result.payment,
    });
  })
);

// POST /api/payments/failure
router.post(
  '/failure',
  asyncHandler(async (req, res) => {
    const { bookingId, razorpay_order_id, reason, releaseSeats } = req.body || {};
    const booking = await recordClientPaymentFailure({
      bookingId,
      userId: req.user.id,
      razorpayOrderId: razorpay_order_id,
      reason,
      releaseSeats: Boolean(releaseSeats),
    });

    res.json({
      success: true,
      booking,
    });
  })
);

export default router;
