import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { env } from '../config/env.js';
import { Booking } from '../models/Booking.js';
import { Flight } from '../models/Flight.js';
import { Payment } from '../models/Payment.js';
import { Seat } from '../models/Seat.js';
import { calculateFareBreakdown } from '../utils/fareCalculator.js';
import { generateUniquePnr } from '../utils/pnr.js';
import { runWithTransaction } from '../utils/dbTransaction.js';
import { AppError } from '../utils/errors.js';

export function isRazorpayConfigured() {
  return Boolean(
    env.razorpayKeyId &&
      env.razorpayKeySecret &&
      !env.razorpayKeyId.includes('your_key_id') &&
      !env.razorpayKeySecret.includes('your_razorpay_test_secret')
  );
}

export function getRazorpayClient(customClient = null) {
  if (customClient) return customClient;
  if (!isRazorpayConfigured()) {
    throw new AppError(
      'Razorpay Test Mode credentials (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) are not configured on the server.',
      503,
      'RAZORPAY_NOT_CONFIGURED'
    );
  }
  return new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
}

/**
 * Constant-time HMAC-SHA256 verification of Razorpay checkout signature.
 */
export function verifyRazorpaySignature({
  orderId,
  paymentId,
  signature,
  secret = env.razorpayKeySecret,
}) {
  if (!orderId || !paymentId || !signature || !secret) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(String(signature), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Create a Razorpay Test Mode order for a held booking.
 */
export async function createRazorpayOrder({ bookingId, userId, razorpayClient = null }) {
  const client = getRazorpayClient(razorpayClient);

  return runWithTransaction(async (session) => {
    const bookingQuery = Booking.findById(bookingId);
    if (session) bookingQuery.session(session);
    const booking = await bookingQuery;

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }
    if (booking.userId.toString() !== userId) {
      throw new AppError('Access denied for this booking', 403, 'FORBIDDEN');
    }
    if (booking.bookingStatus === 'CONFIRMED') {
      throw new AppError('Booking is already confirmed', 400, 'ALREADY_CONFIRMED');
    }
    if (booking.bookingStatus === 'CANCELLED') {
      throw new AppError('Cannot pay for a cancelled booking', 400, 'BOOKING_CANCELLED');
    }

    const flightQuery = Flight.findById(booking.flightId);
    if (session) flightQuery.session(session);
    const flight = await flightQuery;

    if (!flight || flight.status === 'cancelled') {
      throw new AppError('Flight is unavailable or cancelled', 400, 'FLIGHT_UNAVAILABLE');
    }

    const now = new Date();
    const newHoldExpiresAt = new Date(now.getTime() + env.seatHoldMinutes * 60 * 1000);
    const seatIds = booking.selectedSeats.map((s) => s.seatId);

    const heldSeats = [];
    for (const seatId of seatIds) {
      const seat = await Seat.findOneAndUpdate(
        {
          _id: seatId,
          flightId: flight._id,
          $or: [
            { status: 'HELD', bookingId: booking._id },
            { status: 'AVAILABLE' },
            { status: 'HELD', holdExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'HELD',
            holdExpiresAt: newHoldExpiresAt,
            heldBy: booking.userId,
            bookingId: booking._id,
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );

      if (!seat) {
        throw new AppError(
          'Your seat hold has expired and one or more seats were reserved by another passenger.',
          409,
          'SEAT_HOLD_EXPIRED'
        );
      }
      heldSeats.push(seat);
    }

    const fareBreakdown = calculateFareBreakdown({
      flight,
      seats: heldSeats,
      travelClass: booking.travelClass,
    });

    booking.fareBreakdown = fareBreakdown;
    booking.totalFare = fareBreakdown.totalFare;
    booking.holdExpiresAt = newHoldExpiresAt;
    if (booking.bookingStatus === 'PAYMENT_FAILED' || booking.bookingStatus === 'EXPIRED') {
      booking.bookingStatus = 'PENDING_PAYMENT';
    }

    const amountInPaise = Math.round(fareBreakdown.totalFare * 100);
    const rzpOrder = await client.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: `skybook_${booking._id.toString().slice(-14)}`,
      payment_capture: 1,
      notes: {
        bookingId: booking._id.toString(),
        flightNumber: flight.flightNumber,
      },
    });

    const [payment] = await Payment.create(
      [
        {
          bookingId: booking._id,
          userId: booking.userId,
          razorpayOrderId: rzpOrder.id,
          amount: fareBreakdown.totalFare,
          amountInPaise,
          currency: 'INR',
          paymentStatus: 'CREATED',
        },
      ],
      session ? { session } : {}
    );

    booking.paymentId = payment._id;
    await booking.save(session ? { session } : {});

    return {
      orderId: rzpOrder.id,
      amount: amountInPaise,
      amountInInr: fareBreakdown.totalFare,
      currency: 'INR',
      keyId: env.razorpayKeyId,
      bookingId: booking._id.toString(),
      holdExpiresAt: newHoldExpiresAt,
    };
  });
}

/**
 * Verify Razorpay signature + fetch Razorpay payment status & amount + confirm booking atomically.
 */
export async function verifyAndConfirmPayment({
  bookingId,
  userId,
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  razorpayClient = null,
  webhookSecret = env.razorpayKeySecret,
}) {
  if (!bookingId || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    throw new AppError(
      'bookingId, razorpay_order_id, razorpay_payment_id, and razorpay_signature are required',
      400,
      'VALIDATION_ERROR'
    );
  }

  const client = getRazorpayClient(razorpayClient);

  const payment = await Payment.findOne({ razorpayOrderId, bookingId });
  if (!payment) {
    throw new AppError('Payment order record not found for this booking', 404, 'PAYMENT_NOT_FOUND');
  }
  if (payment.userId.toString() !== userId) {
    throw new AppError('Access denied for this payment', 403, 'FORBIDDEN');
  }

  if (payment.paymentStatus === 'PAID') {
    const existingBooking = await Booking.findById(bookingId).populate('flightId').populate('paymentId');
    if (existingBooking?.bookingStatus === 'CONFIRMED') {
      return { booking: existingBooking, payment };
    }
  }

  const signatureValid = verifyRazorpaySignature({
    orderId: razorpayOrderId,
    paymentId: razorpayPaymentId,
    signature: razorpaySignature,
    secret: webhookSecret,
  });

  if (!signatureValid) {
    await markPaymentFailed({
      payment,
      bookingId,
      reason: 'Invalid Razorpay HMAC-SHA256 signature',
      releaseSeats: false,
    });
    throw new AppError('Payment signature verification failed', 400, 'INVALID_PAYMENT_SIGNATURE');
  }

  let rzpPayment;
  try {
    rzpPayment = await client.payments.fetch(razorpayPaymentId);
  } catch (err) {
    await markPaymentFailed({
      payment,
      bookingId,
      reason: `Failed to verify payment with Razorpay: ${err.message}`,
      releaseSeats: false,
    });
    throw new AppError('Unable to verify payment status with Razorpay', 502, 'RAZORPAY_FETCH_FAILED');
  }

  if (!rzpPayment || rzpPayment.order_id !== razorpayOrderId) {
    await markPaymentFailed({
      payment,
      bookingId,
      reason: 'Razorpay payment order_id mismatch',
      releaseSeats: false,
    });
    throw new AppError('Payment order mismatch detected', 400, 'PAYMENT_ORDER_MISMATCH');
  }

  if (Number(rzpPayment.amount) !== Number(payment.amountInPaise)) {
    await markPaymentFailed({
      payment,
      bookingId,
      reason: `Amount mismatch: expected ${payment.amountInPaise} paise, got ${rzpPayment.amount}`,
      releaseSeats: false,
    });
    throw new AppError('Payment amount does not match booking total', 400, 'PAYMENT_AMOUNT_MISMATCH');
  }

  if (rzpPayment.status === 'authorized' && typeof client.payments.capture === 'function') {
    rzpPayment = await client.payments.capture(razorpayPaymentId, payment.amountInPaise, 'INR');
  }

  if (rzpPayment.status !== 'captured') {
    await markPaymentFailed({
      payment,
      bookingId,
      reason: `Payment status is ${rzpPayment.status}, expected captured`,
      releaseSeats: false,
    });
    throw new AppError(
      `Payment is not captured (status: ${rzpPayment.status})`,
      400,
      'PAYMENT_NOT_CAPTURED'
    );
  }

  let bookedSeatIds = [];
  let bookingConfirmed = false;

  const compensate = async () => {
    if (bookedSeatIds.length > 0 && !bookingConfirmed) {
      const holdRestore = new Date(Date.now() + env.seatHoldMinutes * 60 * 1000);
      await Seat.updateMany(
        { _id: { $in: bookedSeatIds }, bookingId, status: 'BOOKED' },
        { $set: { status: 'HELD', holdExpiresAt: holdRestore } }
      );
    }
  };

  const { confirmedBooking, updatedPayment } = await runWithTransaction(async (session) => {
    const bookingQuery = Booking.findById(bookingId);
    if (session) bookingQuery.session(session);
    const booking = await bookingQuery;

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }
    if (booking.bookingStatus === 'CANCELLED') {
      throw new AppError('Booking has been cancelled', 400, 'BOOKING_CANCELLED');
    }

    const seatIds = booking.selectedSeats.map((s) => s.seatId);
    const seatResult = await Seat.updateMany(
      {
        _id: { $in: seatIds },
        bookingId: booking._id,
        status: 'HELD',
      },
      {
        $set: {
          status: 'BOOKED',
          holdExpiresAt: null,
        },
      },
      session ? { session } : {}
    );

    if (seatResult.modifiedCount !== seatIds.length) {
      // Revert any partial seat transition in standalone mode
      bookedSeatIds = seatIds;
      throw new AppError(
        'Seat reservation expired before payment confirmation could complete',
        409,
        'SEAT_HOLD_EXPIRED'
      );
    }
    bookedSeatIds = seatIds;

    const pnr = booking.pnr || (await generateUniquePnr(session));
    booking.pnr = pnr;
    booking.bookingStatus = 'CONFIRMED';
    booking.holdExpiresAt = null;
    booking.paymentId = payment._id;
    await booking.save(session ? { session } : {});
    bookingConfirmed = true;

    const savedPayment = await Payment.findByIdAndUpdate(
      payment._id,
      {
        $set: {
          razorpayPaymentId,
          razorpaySignature,
          paymentStatus: 'PAID',
          failureReason: null,
          verifiedAt: new Date(),
        },
      },
      { new: true, ...(session ? { session } : {}) }
    );

    return { confirmedBooking: booking, updatedPayment: savedPayment };
  }, compensate);

  const populatedBooking = await Booking.findById(confirmedBooking._id)
    .populate('flightId')
    .populate('paymentId');

  return {
    booking: populatedBooking,
    payment: updatedPayment,
  };
}

async function markPaymentFailed({ payment, bookingId, reason, releaseSeats = false }) {
  if (payment) {
    payment.paymentStatus = 'FAILED';
    payment.failureReason = reason;
    await payment.save();
  }

  const booking = await Booking.findById(bookingId);
  if (booking && booking.bookingStatus !== 'CONFIRMED' && booking.bookingStatus !== 'CANCELLED') {
    booking.bookingStatus = 'PAYMENT_FAILED';
    if (releaseSeats) {
      const seatIds = booking.selectedSeats.map((s) => s.seatId);
      await Seat.updateMany(
        { _id: { $in: seatIds }, bookingId: booking._id, status: 'HELD' },
        {
          $set: {
            status: 'AVAILABLE',
            holdExpiresAt: null,
            heldBy: null,
            bookingId: null,
          },
        }
      );
      booking.holdExpiresAt = null;
    }
    await booking.save();
  }
}

export async function recordClientPaymentFailure({
  bookingId,
  userId,
  razorpayOrderId,
  reason = 'Payment failed or cancelled by user',
  releaseSeats = false,
}) {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
  }
  if (booking.userId.toString() !== userId) {
    throw new AppError('Access denied for this booking', 403, 'FORBIDDEN');
  }
  if (booking.bookingStatus === 'CONFIRMED') {
    return booking;
  }

  const payment = razorpayOrderId
    ? await Payment.findOne({ razorpayOrderId, bookingId })
    : await Payment.findById(booking.paymentId);

  await markPaymentFailed({ payment, bookingId, reason, releaseSeats });
  return Booking.findById(bookingId).populate('flightId').populate('paymentId');
}
