import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/db.js';
import { Flight } from '../src/models/Flight.js';
import { Seat } from '../src/models/Seat.js';
import { User } from '../src/models/User.js';
import { Booking } from '../src/models/Booking.js';
import { Payment } from '../src/models/Payment.js';
import { reserveSeatsAndCreateBooking, releaseBookingHold } from '../src/services/bookingService.js';
import {
  createRazorpayOrder,
  isRazorpayConfigured,
  recordClientPaymentFailure,
  verifyAndConfirmPayment,
} from '../src/services/paymentService.js';
import { errorHandler } from '../src/utils/errors.js';

test('errorHandler formats Razorpay SDK error objects without falling back to generic 500', () => {
  let capturedStatus = null;
  let capturedBody = null;
  const mockRes = {
    status(code) {
      capturedStatus = code;
      return this;
    },
    json(body) {
      capturedBody = body;
      return this;
    },
  };

  errorHandler(
    { statusCode: 400, error: { code: 'BAD_REQUEST_ERROR', description: 'Invalid receipt' } },
    {},
    mockRes,
    () => {}
  );

  assert.equal(capturedStatus, 400);
  assert.equal(capturedBody.error.code, 'BAD_REQUEST_ERROR');
  assert.equal(capturedBody.error.message, 'Invalid receipt');
});

test('Razorpay payment regression: SDK errors and capture failures never return unhandled 500 or false confirmation', async (t) => {
  await connectDatabase();

  const user = await User.findOne({ email: 'passenger@skybook.in' });
  const flight = await Flight.findOne({
    source: 'DEL',
    destination: 'BOM',
    status: 'scheduled',
    departureTime: { $gt: new Date() },
  });
  const seat = await Seat.findOne({ flightId: flight._id, class: 'economy', status: 'AVAILABLE' });

  const booking = await reserveSeatsAndCreateBooking({
    userId: user._id,
    flightId: flight._id.toString(),
    travelClass: 'economy',
    seatNumbers: [seat.seatNo],
    passengerDetails: [{ fullName: 'Regression Pax', age: 25, gender: 'Male', seatNo: seat.seatNo }],
    contactInfo: { email: user.email, phone: '9876543210' },
  });

  t.after(async () => {
    await releaseBookingHold(booking._id.toString(), user._id.toString(), true).catch(() => {});
    await Seat.updateOne(
      { _id: seat._id },
      { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } }
    );
    await Payment.deleteMany({ bookingId: booking._id });
    await Booking.deleteOne({ _id: booking._id });
    await mongoose.disconnect();
  });

  // 1. createRazorpayOrder when Razorpay SDK throws { statusCode: 400, error: { description } }
  await assert.rejects(
    () =>
      createRazorpayOrder({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayClient: {
          orders: {
            create: async () => {
              throw {
                statusCode: 400,
                error: { code: 'BAD_REQUEST_ERROR', description: 'Receipt length invalid' },
              };
            },
          },
        },
      }),
    (err) =>
      err.statusCode === 400 &&
      err.code === 'RAZORPAY_ORDER_FAILED' &&
      err.message.includes('Receipt length invalid')
  );

  // 2. createRazorpayOrder when Razorpay SDK crashes with TypeError on network error
  await assert.rejects(
    () =>
      createRazorpayOrder({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayClient: {
          orders: {
            create: async () => {
              throw new TypeError("Cannot read properties of undefined (reading 'status')");
            },
          },
        },
      }),
    (err) => err.statusCode === 502 && err.code === 'RAZORPAY_ORDER_FAILED'
  );

  // 3. Create valid order, then simulate payments.fetch Razorpay SDK error during verify
  const secret = 'rzp_test_reg_secret';
  const orderId = `order_reg_${Date.now()}`;
  const paymentId = `pay_reg_${Date.now()}`;
  const order = await createRazorpayOrder({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayClient: {
      orders: {
        create: async (opts) => ({ id: orderId, amount: opts.amount, currency: opts.currency }),
      },
    },
  });

  const validSig = crypto
    .createHmac('sha256', secret)
    .update(`${order.orderId}|${paymentId}`)
    .digest('hex');

  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayOrderId: order.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: validSig,
        webhookSecret: secret,
        razorpayClient: {
          payments: {
            fetch: async () => {
              throw { statusCode: 401, error: { description: 'Authentication failed' } };
            },
          },
        },
      }),
    (err) =>
      err.statusCode === 502 &&
      err.code === 'RAZORPAY_FETCH_FAILED' &&
      err.message.includes('Authentication failed')
  );

  const failedPay = await Payment.findOne({ razorpayOrderId: order.orderId }).lean();
  assert.equal(failedPay.paymentStatus, 'FAILED');
  assert.ok(failedPay.failureReason.includes('Authentication failed'));

  // 4. Retry order -> authorized payment where capture fails -> 502 (not 500), booking stays PAYMENT_FAILED
  const order2Id = `order_reg2_${Date.now()}`;
  const order2 = await createRazorpayOrder({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayClient: {
      orders: {
        create: async (opts) => ({ id: order2Id, amount: opts.amount, currency: opts.currency }),
      },
    },
  });
  const sig2 = crypto
    .createHmac('sha256', secret)
    .update(`${order2.orderId}|${paymentId}`)
    .digest('hex');

  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayOrderId: order2.orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: sig2,
        webhookSecret: secret,
        razorpayClient: {
          payments: {
            fetch: async () => ({
              id: paymentId,
              order_id: order2.orderId,
              amount: order2.amount,
              currency: 'INR',
              status: 'authorized',
            }),
            capture: async () => {
              throw { statusCode: 500, error: { description: 'Gateway timeout during capture' } };
            },
          },
        },
      }),
    (err) => err.statusCode === 502 && err.code === 'RAZORPAY_CAPTURE_FAILED'
  );

  const finalBooking = await Booking.findById(booking._id).lean();
  assert.equal(finalBooking.bookingStatus, 'PAYMENT_FAILED');
  assert.equal(finalBooking.pnr, undefined);
});

test('Razorpay payment flow: invalid bookingId, failure/cancel, invalid signature, amount mismatch, retry, concurrent verify, and real Test Mode order creation', async (t) => {
  await connectDatabase();

  const user = await User.findOne({ email: 'passenger@skybook.in' });
  const flight = await Flight.findOne({
    source: 'DEL',
    destination: 'BOM',
    status: 'scheduled',
    departureTime: { $gt: new Date() },
  });
  const seat = await Seat.findOne({ flightId: flight._id, class: 'economy', status: 'AVAILABLE' });

  const booking = await reserveSeatsAndCreateBooking({
    userId: user._id,
    flightId: flight._id.toString(),
    travelClass: 'economy',
    seatNumbers: [seat.seatNo],
    passengerDetails: [{ fullName: 'Payment Flow Pax', age: 28, gender: 'Female', seatNo: seat.seatNo }],
    contactInfo: { email: user.email, phone: '9876543210' },
  });

  t.after(async () => {
    await Seat.updateOne(
      { _id: seat._id },
      { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } }
    );
    await Payment.deleteMany({ bookingId: booking._id });
    await Booking.deleteOne({ _id: booking._id });
    await mongoose.disconnect();
  });

  // 1. Invalid bookingId format returns 400 VALIDATION_ERROR instead of Mongoose CastError 500
  await assert.rejects(
    () =>
      createRazorpayOrder({
        bookingId: 'not-an-object-id',
        userId: user._id.toString(),
        razorpayClient: { orders: { create: async () => ({ id: 'order_unused' }) } },
      }),
    (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
  );

  // 2. Real Razorpay Test Mode order creation (when keys are configured in .env)
  if (isRazorpayConfigured()) {
    const liveOrder = await createRazorpayOrder({
      bookingId: booking._id.toString(),
      userId: user._id.toString(),
    });
    assert.ok(liveOrder.orderId.startsWith('order_'));
    assert.equal(liveOrder.currency, 'INR');
    assert.equal(liveOrder.amount, booking.totalFare * 100);

    // Client cancellation / modal dismiss keeps seat hold active for retry and leaves no PNR
    const failedBooking = await recordClientPaymentFailure({
      bookingId: booking._id.toString(),
      userId: user._id.toString(),
      razorpayOrderId: liveOrder.orderId,
      reason: 'Checkout closed before completing payment',
      releaseSeats: false,
    });
    assert.equal(failedBooking.bookingStatus, 'PAYMENT_FAILED');
    assert.equal(failedBooking.pnr, undefined);
  }

  // 3. Retry Payment creates a fresh order
  const secret = 'rzp_test_flow_secret';
  const retryOrderId = `order_retry_${Date.now()}`;
  const retryOrder = await createRazorpayOrder({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayClient: {
      orders: {
        create: async (opts) => ({ id: retryOrderId, amount: opts.amount, currency: opts.currency }),
      },
    },
  });
  assert.equal(retryOrder.orderId, retryOrderId);

  // 4. Invalid signature rejected with 400 and never confirms booking
  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayOrderId: retryOrderId,
        razorpayPaymentId: 'pay_bad_sig_1',
        razorpaySignature: 'invalid_sig',
        webhookSecret: secret,
        razorpayClient: { payments: { fetch: async () => ({}) } },
      }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_SIGNATURE'
  );
  const afterBadSig = await Booking.findById(booking._id).lean();
  assert.equal(afterBadSig.bookingStatus, 'PAYMENT_FAILED');
  assert.equal(afterBadSig.pnr, undefined);

  // 5. Amount mismatch rejected with 400
  const retryOrder2Id = `order_retry2_${Date.now()}`;
  const retryOrder2 = await createRazorpayOrder({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayClient: {
      orders: {
        create: async (opts) => ({ id: retryOrder2Id, amount: opts.amount, currency: opts.currency }),
      },
    },
  });
  const payMismatchId = `pay_mismatch_${Date.now()}`;
  const mismatchSig = crypto
    .createHmac('sha256', secret)
    .update(`${retryOrder2Id}|${payMismatchId}`)
    .digest('hex');

  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: booking._id.toString(),
        userId: user._id.toString(),
        razorpayOrderId: retryOrder2Id,
        razorpayPaymentId: payMismatchId,
        razorpaySignature: mismatchSig,
        webhookSecret: secret,
        razorpayClient: {
          payments: {
            fetch: async () => ({
              id: payMismatchId,
              order_id: retryOrder2Id,
              amount: retryOrder2.amount - 100,
              currency: 'INR',
              status: 'captured',
            }),
          },
        },
      }),
    (err) => err.statusCode === 400 && err.code === 'PAYMENT_AMOUNT_MISMATCH'
  );

  // 6. Retry valid order -> concurrent + sequential verify calls produce ONE capture, ONE PNR, and keep seat BOOKED
  const finalOrderId = `order_final_${Date.now()}`;
  const finalOrder = await createRazorpayOrder({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayClient: {
      orders: {
        create: async (opts) => ({ id: finalOrderId, amount: opts.amount, currency: opts.currency }),
      },
    },
  });
  const finalPayId = `pay_final_${Date.now()}`;
  const finalSig = crypto
    .createHmac('sha256', secret)
    .update(`${finalOrderId}|${finalPayId}`)
    .digest('hex');

  let captureCalls = 0;
  let capturedState = 'authorized';
  const rzpStub = {
    payments: {
      fetch: async () => ({
        id: finalPayId,
        order_id: finalOrderId,
        amount: finalOrder.amount,
        currency: 'INR',
        status: capturedState,
      }),
      capture: async () => {
        captureCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        capturedState = 'captured';
        return {
          id: finalPayId,
          order_id: finalOrderId,
          amount: finalOrder.amount,
          currency: 'INR',
          status: 'captured',
        };
      },
    },
  };

  const [resA, resB] = await Promise.all([
    verifyAndConfirmPayment({
      bookingId: booking._id.toString(),
      userId: user._id.toString(),
      razorpayOrderId: finalOrderId,
      razorpayPaymentId: finalPayId,
      razorpaySignature: finalSig,
      webhookSecret: secret,
      razorpayClient: rzpStub,
    }),
    verifyAndConfirmPayment({
      bookingId: booking._id.toString(),
      userId: user._id.toString(),
      razorpayOrderId: finalOrderId,
      razorpayPaymentId: finalPayId,
      razorpaySignature: finalSig,
      webhookSecret: secret,
      razorpayClient: rzpStub,
    }),
  ]);

  const resSequential = await verifyAndConfirmPayment({
    bookingId: booking._id.toString(),
    userId: user._id.toString(),
    razorpayOrderId: finalOrderId,
    razorpayPaymentId: finalPayId,
    razorpaySignature: finalSig,
    webhookSecret: secret,
    razorpayClient: rzpStub,
  });

  assert.equal(captureCalls, 1);
  assert.equal(resA.booking.bookingStatus, 'CONFIRMED');
  assert.equal(resB.booking.bookingStatus, 'CONFIRMED');
  assert.equal(resSequential.booking.bookingStatus, 'CONFIRMED');
  assert.equal(resA.booking.pnr, resB.booking.pnr);
  assert.equal(resA.booking.pnr, resSequential.booking.pnr);

  const seatAfter = await Seat.findById(seat._id).lean();
  assert.equal(seatAfter.status, 'BOOKED');
  assert.equal(seatAfter.bookingId.toString(), booking._id.toString());

  const paidCount = await Payment.countDocuments({ bookingId: booking._id, paymentStatus: 'PAID' });
  assert.equal(paidCount, 1);
});
