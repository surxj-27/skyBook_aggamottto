import test from 'node:test';
import assert from 'node:assert/strict';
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
import { RebookingOffer } from '../src/models/RebookingOffer.js';
import { buildSeatsForFlight } from '../src/utils/seatGenerator.js';
import { confirmBookingDevDemoOnly } from '../src/services/devDemoPaymentService.js';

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

test('E-Ticket PDF & Web Check-in security, eligibility, idempotency, and QR verification', async (t) => {
  await connectDatabase();
  const app = createApp();

  const ts = Date.now();
  const createdUserIds = [];
  const createdFlightIds = [];
  const createdBookingIds = [];

  t.after(async () => {
    if (createdBookingIds.length > 0) {
      await RebookingOffer.deleteMany({ bookingId: { $in: createdBookingIds } });
      await Payment.deleteMany({ bookingId: { $in: createdBookingIds } });
      await Booking.deleteMany({ _id: { $in: createdBookingIds } });
    }
    if (createdFlightIds.length > 0) {
      await Seat.deleteMany({ flightId: { $in: createdFlightIds } });
      await Flight.deleteMany({ _id: { $in: createdFlightIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  const makePassenger = async (tag) => {
    const res = await invokeExpress(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: `CheckIn Pax ${tag}`,
        email: `checkin_${tag}_${ts}@skybook.test`,
        password: 'Password@123',
      },
    });
    assert.equal(res.status, 201);
    createdUserIds.push(res.json.user.id);
    return res.json;
  };

  const paxA = await makePassenger('A');
  const paxB = await makePassenger('B');

  const adminLogin = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'admin@skybook.in', password: 'Admin@123' },
  });
  const adminToken = adminLogin.json.token;

  const makeFlight = async (hoursAhead, numSuffix) => {
    const dep = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
    const flight = await Flight.create({
      airline: 'SkyBook DemoAir',
      flightNumber: `SB-${numSuffix}-${ts.toString().slice(-4)}`,
      source: 'JAI',
      destination: 'BLR',
      departureTime: dep,
      arrivalTime: new Date(dep.getTime() + 130 * 60 * 1000),
      duration: 130,
      stops: 0,
      fares: { economy: 4800, business: 13500 },
      travelClasses: ['economy', 'business'],
      status: 'scheduled',
      gate: 'G7',
      terminal: 'T3',
    });
    await Seat.insertMany(buildSeatsForFlight(flight._id));
    createdFlightIds.push(flight._id);
    return flight;
  };

  // Flight inside 48h check-in window (12 hours ahead) & Flight outside 48h window (72 hours ahead)
  const nearFlight = await makeFlight(12, '101');
  const farFlight = await makeFlight(72, '102');
  const disruptedFlight = await makeFlight(16, '103');

  const reserveAndOptConfirm = async (user, flight, seatNo, confirm = true) => {
    const r = await invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${user.token}` },
      body: {
        flightId: flight._id.toString(),
        travelClass: 'economy',
        seatNumbers: [seatNo],
        passengerDetails: [{ fullName: user.user.name, age: 29, gender: 'Male', seatNo }],
        contactInfo: { email: user.user.email, phone: '9876543210' },
      },
    });
    assert.equal(r.status, 201);
    const bId = r.json.booking._id;
    createdBookingIds.push(bId);
    if (confirm) {
      return confirmBookingDevDemoOnly({ bookingId: bId, userId: user.user.id });
    }
    return r.json.booking;
  };

  const confirmedBooking = await reserveAndOptConfirm(paxA, nearFlight, '5A', true);
  const unpaidBooking = await reserveAndOptConfirm(paxA, nearFlight, '5B', false);
  const farBooking = await reserveAndOptConfirm(paxA, farFlight, '5C', true);
  const cancelledBooking = await reserveAndOptConfirm(paxA, nearFlight, '5D', true);
  const disruptedBooking = await reserveAndOptConfirm(paxA, disruptedFlight, '5E', true);

  // Cancel cancelledBooking
  await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${cancelledBooking._id}/cancel`,
    headers: { Authorization: `Bearer ${paxA.token}` },
  });

  // Admin cancels disruptedFlight (leaving disruptedBooking unresolved)
  await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${disruptedFlight._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  // 1. E-Ticket PDF tests
  const unauthTicket = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${confirmedBooking._id}/eticket`,
  });
  assert.equal(unauthTicket.status, 401);

  const otherUserTicket = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${confirmedBooking._id}/eticket`,
    headers: { Authorization: `Bearer ${paxB.token}` },
  });
  assert.equal(otherUserTicket.status, 403);

  const unpaidTicket = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${unpaidBooking._id}/eticket`,
    headers: { Authorization: `Bearer ${paxA.token}` },
  });
  assert.equal(unpaidTicket.status, 400);

  const validTicket = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${confirmedBooking._id}/eticket`,
    headers: { Authorization: `Bearer ${paxA.token}` },
  });
  assert.equal(validTicket.status, 200);
  assert.equal(validTicket.headers['content-type'], 'application/pdf');
  assert.match(
    validTicket.headers['content-disposition'],
    new RegExp(`SkyBook-ETicket-${confirmedBooking.pnr}\\.pdf`)
  );
  assert.equal(validTicket.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

  // 2. Web Check-in eligibility & validation tests
  const unpaidCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${unpaidBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5B', passengerName: paxA.user.name },
  });
  assert.equal(unpaidCheckin.status, 400);

  const cancelledCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${cancelledBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5D', passengerName: paxA.user.name },
  });
  assert.equal(cancelledCheckin.status, 400);

  const disruptedCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${disruptedBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5E', passengerName: paxA.user.name },
  });
  assert.equal(disruptedCheckin.status, 400);

  const outsideWindowCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${farBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5C', passengerName: paxA.user.name },
  });
  assert.equal(outsideWindowCheckin.status, 400);
  assert.equal(outsideWindowCheckin.json.error.code, 'CHECKIN_WINDOW_NOT_OPEN');

  const wrongSeatCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${confirmedBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '9F', passengerName: paxA.user.name },
  });
  assert.equal(wrongSeatCheckin.status, 400);

  const unauthCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${confirmedBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxB.token}` },
    body: { seatNo: '5A', passengerName: paxA.user.name },
  });
  assert.equal(unauthCheckin.status, 403);

  // 3. Valid Web Check-in -> generates unique ref + PII-free QR payload
  const checkinOk = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${confirmedBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5A', passengerName: paxA.user.name },
  });
  assert.equal(checkinOk.status, 200);
  assert.equal(checkinOk.json.alreadyCheckedIn, false);
  assert.match(checkinOk.json.boardingPassRef, new RegExp(`^BP-${confirmedBooking.pnr}-[A-F0-9]{6}$`));
  assert.ok(checkinOk.json.qrCodeDataUrl.startsWith('data:image/png;base64,'));

  // Ensure QR payload contains ONLY secure verification reference (no passenger PII)
  const parsedQr = JSON.parse(checkinOk.json.qrPayload);
  assert.deepEqual(Object.keys(parsedQr).sort(), ['ref', 'token', 'v']);
  assert.equal(parsedQr.ref, checkinOk.json.boardingPassRef);
  assert.equal(checkinOk.json.qrPayload.includes(paxA.user.name), false);
  assert.equal(checkinOk.json.qrPayload.includes(paxA.user.email), false);

  // 4. Duplicate check-in is idempotent and returns exact same boardingPassRef & qrPayload
  const dupCheckin = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/${confirmedBooking._id}/checkin`,
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { seatNo: '5A', passengerName: paxA.user.name },
  });
  assert.equal(dupCheckin.status, 200);
  assert.equal(dupCheckin.json.alreadyCheckedIn, true);
  assert.equal(dupCheckin.json.boardingPassRef, checkinOk.json.boardingPassRef);
  assert.equal(dupCheckin.json.qrPayload, checkinOk.json.qrPayload);

  // 5. Read-only boarding-pass-details & PDF boarding pass
  const bpDetails = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${confirmedBooking._id}/boarding-pass-details`,
    headers: { Authorization: `Bearer ${paxA.token}` },
  });
  assert.equal(bpDetails.status, 200);
  assert.equal(bpDetails.json.boardingPassRef, checkinOk.json.boardingPassRef);

  const bpPdf = await invokeExpress(app, {
    method: 'GET',
    url: `/api/bookings/${confirmedBooking._id}/boarding-pass`,
    headers: { Authorization: `Bearer ${paxA.token}` },
  });
  assert.equal(bpPdf.status, 200);
  assert.equal(bpPdf.headers['content-type'], 'application/pdf');
  assert.equal(bpPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

  // 6. QR verification endpoint returns valid booking/check-in status & blocks tampered/other user
  const verifyOk = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/boarding-pass/verify',
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { qrData: checkinOk.json.qrPayload },
  });
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.json.valid, true);
  assert.equal(verifyOk.json.checkInStatus, 'CHECKED_IN');
  assert.equal(verifyOk.json.pnr, confirmedBooking.pnr);
  assert.deepEqual(verifyOk.json.seats, ['5A']);

  const verifyTampered = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/boarding-pass/verify',
    headers: { Authorization: `Bearer ${paxA.token}` },
    body: { boardingPassRef: checkinOk.json.boardingPassRef, verificationToken: 'tampered_token' },
  });
  assert.equal(verifyTampered.status, 400);

  const verifyOtherUser = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/boarding-pass/verify',
    headers: { Authorization: `Bearer ${paxB.token}` },
    body: { qrData: checkinOk.json.qrPayload },
  });
  assert.equal(verifyOtherUser.status, 403);
});
