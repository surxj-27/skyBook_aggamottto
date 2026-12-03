import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/db.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Flight } from '../src/models/Flight.js';
import { Seat } from '../src/models/Seat.js';
import { Booking } from '../src/models/Booking.js';
import { Payment } from '../src/models/Payment.js';
import { createRazorpayOrder, verifyAndConfirmPayment } from '../src/services/paymentService.js';
import { releaseExpiredSeatHolds } from '../src/services/seatSweeper.js';

function invokeExpress(app, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = new Readable({
      read() {
        if (payload) this.push(payload);
        this.push(null);
      },
    });
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = {
      ...(payload
        ? {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(payload)),
          }
        : {}),
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    };
    const fakeSocket = new PassThrough();
    fakeSocket.remoteAddress = '127.0.0.1';
    req.socket = fakeSocket;
    req.connection = fakeSocket;

    const res = new EventEmitter();
    const resHeaders = {};
    const chunks = [];
    res.statusCode = 200;
    res.setHeader = (k, v) => {
      resHeaders[k.toLowerCase()] = v;
    };
    res.getHeader = (k) => resHeaders[k.toLowerCase()];
    res.removeHeader = (k) => delete resHeaders[k.toLowerCase()];
    res.writeHead = (code, hdrs = {}) => {
      res.statusCode = code;
      Object.entries(hdrs).forEach(([k, v]) => {
        resHeaders[k.toLowerCase()] = v;
      });
    };
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const buffer = Buffer.concat(chunks);
      const raw = buffer.toString('utf8');
      let json = null;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, headers: resHeaders, buffer, text: raw, json });
    };

    app.handle(req, res, reject);
  });
}

test('End-to-end SkyBook integration against local MongoDB (FR-01 to FR-14)', async (t) => {
  await connectDatabase();
  const app = createApp();

  const cleanupUserEmails = [];
  const cleanupBookingIds = [];
  const cleanupFlightIds = [];

  t.after(async () => {
    for (const bId of cleanupBookingIds) {
      const b = await Booking.findById(bId);
      if (b) {
        await Seat.updateMany(
          { bookingId: b._id },
          { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } }
        );
      }
      await Payment.deleteMany({ bookingId: bId });
      await Booking.deleteOne({ _id: bId });
    }
    for (const fId of cleanupFlightIds) {
      await Seat.deleteMany({ flightId: fId });
      await Flight.deleteOne({ _id: fId });
    }
    if (cleanupUserEmails.length > 0) {
      await User.deleteMany({ email: { $in: cleanupUserEmails } });
    }
    await mongoose.disconnect();
  });

  // 1. FR-01: Register Passenger A & Passenger B, check /me, login Admin, verify RBAC 403
  const emailA = `e2e_pax_a_${Date.now()}@skybook.test`;
  const emailB = `e2e_pax_b_${Date.now()}@skybook.test`;
  cleanupUserEmails.push(emailA, emailB);

  const regA = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Passenger Alpha', email: emailA, password: 'Password@123' },
  });
  assert.equal(regA.status, 201);
  assert.equal(regA.json.user.role, 'passenger');
  const tokenA = regA.json.token;

  const regB = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Passenger Beta', email: emailB, password: 'Password@123' },
  });
  assert.equal(regB.status, 201);
  const tokenB = regB.json.token;

  const meRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/auth/me',
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.json.user.email, emailA);

  const forbiddenAdmin = await invokeExpress(app, {
    method: 'GET',
    url: '/api/admin/analytics',
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(forbiddenAdmin.status, 403);

  const adminLogin = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'admin@skybook.in', password: 'Admin@123' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.json.user.role, 'admin');
  const adminToken = adminLogin.json.token;

  // 2. FR-02, FR-03, FR-11: Search DEL -> BOM (demo inventory) + filters + sorting + fare calendar
  const searchRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/search?source=DEL&destination=BOM&date=2026-12-04&passengers=1&travelClass=economy&stops=0&sortBy=fastest&mode=demo',
  });
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.dataSource, 'demo_mongodb');
  assert.ok(searchRes.json.count >= 4);
  assert.ok(searchRes.json.flights.every((f) => f.stops === 0));
  const targetFlight = searchRes.json.flights[0];

  const calRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/fare-calendar?source=DEL&destination=BOM&travelClass=economy',
  });
  assert.equal(calRes.status, 200);
  assert.equal(calRes.json.calendar.length, 15);

  // 3. FR-06: Multi-seat partial-conflict rollback (Seat 10A held by B, A requests [10B, 10A] -> 409 & 10B stays AVAILABLE)
  const holdBRes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${tokenB}` },
    body: {
      flightId: targetFlight._id,
      travelClass: 'economy',
      seatNumbers: ['10A'],
      passengerDetails: [{ fullName: 'Beta One', age: 29, gender: 'Female', seatNo: '10A' }],
      contactInfo: { email: emailB, phone: '9999999999' },
    },
  });
  assert.equal(holdBRes.status, 201);
  cleanupBookingIds.push(holdBRes.json.booking._id);

  const partialConflictRes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: {
      flightId: targetFlight._id,
      travelClass: 'economy',
      seatNumbers: ['10B', '10A'],
      passengerDetails: [
        { fullName: 'Alpha One', age: 30, gender: 'Male', seatNo: '10B' },
        { fullName: 'Alpha Two', age: 28, gender: 'Female', seatNo: '10A' },
      ],
      contactInfo: { email: emailA, phone: '8888888888' },
    },
  });
  assert.equal(partialConflictRes.status, 409);

  // Verify 10B rolled back cleanly to AVAILABLE
  const seat10B = await Seat.findOne({ flightId: targetFlight._id, seatNo: '10B' }).lean();
  assert.equal(seat10B.status, 'AVAILABLE');

  // Verify Passenger A cannot view Passenger B's booking (403)
  const crossAccess = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${holdBRes.json.booking._id}`,
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(crossAccess.status, 403);

  // 4. FR-04, FR-05, FR-07, FR-14: Reserve seat 10C for A, test Razorpay signature/amount validation & confirm
  const reserveARes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: {
      flightId: targetFlight._id,
      travelClass: 'economy',
      seatNumbers: ['10C'],
      passengerDetails: [{ fullName: 'Passenger Alpha', age: 27, gender: 'Male', seatNo: '10C' }],
      contactInfo: { email: emailA, phone: '9876543210' },
    },
  });
  assert.equal(reserveARes.status, 201);
  const bookingAId = reserveARes.json.booking._id;
  cleanupBookingIds.push(bookingAId);

  const testSecret = 'rzp_test_integration_secret';
  const mockOrderId = `order_e2e_${Date.now()}`;
  const mockPaymentId = `pay_e2e_${Date.now()}`;
  let mockFetchResponse = null;

  const mockRazorpayClient = {
    orders: {
      create: async (opts) => ({ id: mockOrderId, amount: opts.amount, currency: opts.currency }),
    },
    payments: {
      fetch: async () => mockFetchResponse,
    },
  };

  const order = await createRazorpayOrder({
    bookingId: bookingAId,
    userId: regA.json.user.id,
    razorpayClient: mockRazorpayClient,
  });
  assert.equal(order.orderId, mockOrderId);
  assert.equal(order.amount, reserveARes.json.booking.totalFare * 100);

  // 4a. Invalid signature -> 400 + PAYMENT_FAILED + no PNR
  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: bookingAId,
        userId: regA.json.user.id,
        razorpayOrderId: mockOrderId,
        razorpayPaymentId: mockPaymentId,
        razorpaySignature: 'tampered_signature',
        razorpayClient: mockRazorpayClient,
        webhookSecret: testSecret,
      }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_SIGNATURE'
  );

  let failedBooking = await Booking.findById(bookingAId).lean();
  assert.equal(failedBooking.bookingStatus, 'PAYMENT_FAILED');
  assert.equal(failedBooking.pnr, undefined);

  // 4b. Retry order & tampered amount -> 400 PAYMENT_AMOUNT_MISMATCH
  const retryOrderId = `order_retry_${Date.now()}`;
  mockRazorpayClient.orders.create = async (opts) => ({
    id: retryOrderId,
    amount: opts.amount,
    currency: opts.currency,
  });
  const retryOrder = await createRazorpayOrder({
    bookingId: bookingAId,
    userId: regA.json.user.id,
    razorpayClient: mockRazorpayClient,
  });

  const validSig = crypto
    .createHmac('sha256', testSecret)
    .update(`${retryOrder.orderId}|${mockPaymentId}`)
    .digest('hex');

  mockFetchResponse = {
    id: mockPaymentId,
    order_id: retryOrder.orderId,
    amount: 100, // tampered amount
    currency: 'INR',
    status: 'captured',
  };

  await assert.rejects(
    () =>
      verifyAndConfirmPayment({
        bookingId: bookingAId,
        userId: regA.json.user.id,
        razorpayOrderId: retryOrder.orderId,
        razorpayPaymentId: mockPaymentId,
        razorpaySignature: validSig,
        razorpayClient: mockRazorpayClient,
        webhookSecret: testSecret,
      }),
    (err) => err.statusCode === 400 && err.code === 'PAYMENT_AMOUNT_MISMATCH'
  );

  // 4c. Valid retry order + exact captured amount -> CONFIRMED + unique PNR + BOOKED seat
  const finalOrderId = `order_ok_${Date.now()}`;
  mockRazorpayClient.orders.create = async (opts) => ({
    id: finalOrderId,
    amount: opts.amount,
    currency: opts.currency,
  });
  const finalOrder = await createRazorpayOrder({
    bookingId: bookingAId,
    userId: regA.json.user.id,
    razorpayClient: mockRazorpayClient,
  });
  const finalSig = crypto
    .createHmac('sha256', testSecret)
    .update(`${finalOrder.orderId}|${mockPaymentId}`)
    .digest('hex');

  mockFetchResponse = {
    id: mockPaymentId,
    order_id: finalOrder.orderId,
    amount: finalOrder.amount,
    currency: 'INR',
    status: 'captured',
  };

  const confirmed = await verifyAndConfirmPayment({
    bookingId: bookingAId,
    userId: regA.json.user.id,
    razorpayOrderId: finalOrder.orderId,
    razorpayPaymentId: mockPaymentId,
    razorpaySignature: finalSig,
    razorpayClient: mockRazorpayClient,
    webhookSecret: testSecret,
  });
  assert.equal(confirmed.booking.bookingStatus, 'CONFIRMED');
  assert.match(confirmed.booking.pnr, /^[A-Z2-9]{6}$/);

  const seat10C = await Seat.findOne({ flightId: targetFlight._id, seatNo: '10C' }).lean();
  assert.equal(seat10C.status, 'BOOKED');

  // 5. FR-08, FR-12: PDF E-Ticket, Web Check-in, QR Code & PDF Boarding Pass
  const ticketRes = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${bookingAId}/eticket`,
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(ticketRes.status, 200);
  assert.equal(ticketRes.headers['content-type'], 'application/pdf');
  assert.equal(ticketRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

  const checkinRes = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${bookingAId}/checkin`,
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { seatNo: '10C', passengerName: 'Passenger Alpha' },
  });
  assert.equal(checkinRes.status, 200);
  assert.equal(checkinRes.json.booking.checkInStatus, 'CHECKED_IN');
  assert.ok(checkinRes.json.qrCodeDataUrl.startsWith('data:image/png;base64,'));

  const bpRes = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${bookingAId}/boarding-pass`,
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(bpRes.status, 200);
  assert.equal(bpRes.headers['content-type'], 'application/pdf');
  assert.equal(bpRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

  // 6. FR-09: My Trips & Cancellation + Seat Release + Refund Status
  const myTripsRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/my',
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(myTripsRes.status, 200);
  assert.equal(myTripsRes.json.bookings.length, 1);
  assert.equal(myTripsRes.json.bookings[0].tripCategory, 'upcoming');

  const cancelRes = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${bookingAId}/cancel`,
    headers: { Authorization: `Bearer ${tokenA}` },
    body: { reason: 'E2E test cancel' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.json.booking.bookingStatus, 'CANCELLED');
  assert.equal(cancelRes.json.booking.refundStatus, 'PROCESSED');

  const releasedSeat10C = await Seat.findOne({ flightId: targetFlight._id, seatNo: '10C' }).lean();
  assert.equal(releasedSeat10C.status, 'AVAILABLE');

  // 7. FR-13: Sweeper releases expired holds automatically
  const pastTime = new Date(Date.now() - 120 * 1000);
  await Seat.updateOne(
    { flightId: targetFlight._id, seatNo: '10A' },
    { $set: { holdExpiresAt: pastTime } }
  );
  await Booking.updateOne(
    { _id: holdBRes.json.booking._id },
    { $set: { holdExpiresAt: pastTime } }
  );

  const sweepResult = await releaseExpiredSeatHolds();
  assert.ok(sweepResult.releasedSeats >= 1);

  const sweptSeat10A = await Seat.findOne({ flightId: targetFlight._id, seatNo: '10A' }).lean();
  assert.equal(sweptSeat10A.status, 'AVAILABLE');
  const sweptBookingB = await Booking.findById(holdBRes.json.booking._id).lean();
  assert.equal(sweptBookingB.bookingStatus, 'EXPIRED');

  // 8. FR-10: Admin add flight, update fare, analytics, cancel flight
  const dep = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
  const arr = new Date(dep.getTime() + 120 * 60 * 1000);
  const createFlightRes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/admin/flights',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: {
      airline: 'SkyBook TestAir',
      flightNumber: `SB-${Date.now().toString().slice(-4)}`,
      source: 'DEL',
      destination: 'GOI',
      departureTime: dep.toISOString(),
      arrivalTime: arr.toISOString(),
      economyFare: 4500,
      businessFare: 12500,
    },
  });
  assert.equal(createFlightRes.status, 201);
  const testFlightId = createFlightRes.json.flight._id;
  cleanupFlightIds.push(testFlightId);

  const fareRes = await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${testFlightId}/fare`,
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { economy: 4800, business: 13200 },
  });
  assert.equal(fareRes.status, 200);
  assert.equal(fareRes.json.flight.fares.economy, 4800);

  const analyticsRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/admin/analytics',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(analyticsRes.status, 200);
  assert.ok(analyticsRes.json.analytics.totalFlights >= 381);

  const cancelFlightRes = await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${testFlightId}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(cancelFlightRes.status, 200);
  assert.equal(cancelFlightRes.json.flight.status, 'cancelled');
});
