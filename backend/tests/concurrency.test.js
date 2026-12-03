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
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = raw ? JSON.parse(raw) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, headers: resHeaders, text: raw, json });
    };

    app.handle(req, res, reject);
  });
}

test('Concurrent seat booking, expired-hold reclaim, and rebooking rollback safety', async (t) => {
  await connectDatabase();
  const app = createApp();

  const ts = Date.now();
  const cleanupUserIds = [];
  const cleanupFlightIds = [];
  const cleanupBookingIds = [];

  t.after(async () => {
    if (cleanupBookingIds.length) {
      await RebookingOffer.deleteMany({ bookingId: { $in: cleanupBookingIds } });
      await Payment.deleteMany({ bookingId: { $in: cleanupBookingIds } });
      await Booking.deleteMany({ _id: { $in: cleanupBookingIds } });
    }
    if (cleanupFlightIds.length) {
      await RebookingOffer.deleteMany({ originalFlightId: { $in: cleanupFlightIds } });
      await Seat.deleteMany({ flightId: { $in: cleanupFlightIds } });
      await Flight.deleteMany({ _id: { $in: cleanupFlightIds } });
    }
    if (cleanupUserIds.length) {
      await User.deleteMany({ _id: { $in: cleanupUserIds } });
    }
    await mongoose.disconnect();
  });

  const makeUser = async (tag) => {
    const res = await invokeExpress(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: `Conc User ${tag}`,
        email: `conc_${tag}_${ts}@skybook.test`,
        password: 'Password@123',
      },
    });
    assert.equal(res.status, 201);
    cleanupUserIds.push(res.json.user.id);
    return res.json;
  };

  const userA = await makeUser('a');
  const userB = await makeUser('b');
  const adminLogin = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'admin@skybook.in', password: 'Admin@123' },
  });
  const adminToken = adminLogin.json.token;

  const mkFlightWithOpenSeats = async (tag, offsetH, openSeatSet) => {
    const dep = new Date(Date.now() + (38 * 24 + offsetH) * 3600 * 1000);
    const flight = await Flight.create({
      airline: 'ConcAir',
      flightNumber: `CN-${tag}-${String(ts).slice(-4)}`,
      source: 'RPR',
      destination: 'NAG',
      departureTime: dep,
      arrivalTime: new Date(dep.getTime() + 70 * 60 * 1000),
      duration: 70,
      stops: 0,
      fares: { economy: 3400, business: 9200 },
      travelClasses: ['economy', 'business'],
      status: 'scheduled',
      gate: 'D1',
      terminal: 'T1',
      aircraft: 'Airbus A320neo',
    });
    const seats = buildSeatsForFlight(flight._id);
    for (const s of seats) {
      if (!openSeatSet.has(s.seatNo)) s.status = 'BOOKED';
    }
    await Seat.insertMany(seats);
    cleanupFlightIds.push(flight._id);
    return flight;
  };

  // 1. Two users concurrently racing for 1 remaining seat across 3 iterations
  for (let i = 1; i <= 3; i += 1) {
    const f = await mkFlightWithOpenSeats(`S${i}`, i, new Set(['5A']));
    const [rA, rB] = await Promise.all([
      invokeExpress(app, {
        method: 'POST',
        url: '/api/bookings/reserve',
        headers: { Authorization: `Bearer ${userA.token}` },
        body: {
          flightId: f._id.toString(),
          travelClass: 'economy',
          seatNumbers: ['5A'],
          passengerDetails: [{ fullName: 'Conc User a', age: 27, gender: 'Male', seatNo: '5A' }],
          contactInfo: { email: userA.user.email, phone: '9876543210' },
        },
      }),
      invokeExpress(app, {
        method: 'POST',
        url: '/api/bookings/reserve',
        headers: { Authorization: `Bearer ${userB.token}` },
        body: {
          flightId: f._id.toString(),
          travelClass: 'economy',
          seatNumbers: ['5A'],
          passengerDetails: [{ fullName: 'Conc User b', age: 29, gender: 'Female', seatNo: '5A' }],
          contactInfo: { email: userB.user.email, phone: '9876543211' },
        },
      }),
    ]);

    assert.deepEqual([rA.status, rB.status].sort(), [201, 409]);
    const winner = rA.status === 201 ? rA : rB;
    const loser = rA.status === 201 ? rB : rA;
    assert.equal(loser.json.error.code, 'SEAT_CONFLICT');
    cleanupBookingIds.push(winner.json.booking._id);

    const bookingsOnFlight = await Booking.countDocuments({ flightId: f._id });
    assert.equal(bookingsOnFlight, 1);

    const seatDoc = await Seat.findOne({ flightId: f._id, seatNo: '5A' }).lean();
    assert.equal(seatDoc.status, 'HELD');
    assert.equal(seatDoc.bookingId.toString(), winner.json.booking._id);
  }

  // 2. Same user sending two simultaneous reserve requests for the same seat
  const multi = await mkFlightWithOpenSeats('M1', 10, new Set(['6A', '6B', '6C']));
  const [same1, same2] = await Promise.all([
    invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${userA.token}` },
      body: {
        flightId: multi._id.toString(),
        travelClass: 'economy',
        seatNumbers: ['6A'],
        passengerDetails: [{ fullName: 'Conc User a', age: 27, gender: 'Male', seatNo: '6A' }],
        contactInfo: { email: userA.user.email, phone: '9876543210' },
      },
    }),
    invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${userA.token}` },
      body: {
        flightId: multi._id.toString(),
        travelClass: 'economy',
        seatNumbers: ['6A'],
        passengerDetails: [{ fullName: 'Conc User a', age: 27, gender: 'Male', seatNo: '6A' }],
        contactInfo: { email: userA.user.email, phone: '9876543210' },
      },
    }),
  ]);
  assert.deepEqual([same1.status, same2.status].sort(), [201, 409]);
  const sameWin = same1.status === 201 ? same1 : same2;
  cleanupBookingIds.push(sameWin.json.booking._id);

  // 3. Expired hold swept concurrently while another user claims the seat
  const expHold = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${userA.token}` },
    body: {
      flightId: multi._id.toString(),
      travelClass: 'economy',
      seatNumbers: ['6B'],
      passengerDetails: [{ fullName: 'Conc User a', age: 27, gender: 'Male', seatNo: '6B' }],
      contactInfo: { email: userA.user.email, phone: '9876543210' },
    },
  });
  assert.equal(expHold.status, 201);
  cleanupBookingIds.push(expHold.json.booking._id);

  const past = new Date(Date.now() - 60000);
  await Seat.updateOne({ flightId: multi._id, seatNo: '6B' }, { $set: { holdExpiresAt: past } });
  await Booking.updateOne({ _id: expHold.json.booking._id }, { $set: { holdExpiresAt: past } });

  const [, reclaimRes] = await Promise.all([
    releaseExpiredSeatHolds(),
    invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${userB.token}` },
      body: {
        flightId: multi._id.toString(),
        travelClass: 'economy',
        seatNumbers: ['6B'],
        passengerDetails: [{ fullName: 'Conc User b', age: 29, gender: 'Female', seatNo: '6B' }],
        contactInfo: { email: userB.user.email, phone: '9876543211' },
      },
    }),
  ]);
  assert.equal(reclaimRes.status, 201);
  cleanupBookingIds.push(reclaimRes.json.booking._id);
  const seat6B = await Seat.findOne({ flightId: multi._id, seatNo: '6B' }).lean();
  assert.equal(seat6B.status, 'HELD');
  assert.equal(seat6B.bookingId.toString(), reclaimRes.json.booking._id);

  // 4. Failed rebooking (needs 2 seats, alt only has 1) must roll back partial alt seat AND preserve old seats BOOKED
  const origFlight = await mkFlightWithOpenSeats('O1', 20, new Set(['8A', '8B']));
  const partialAlt = await mkFlightWithOpenSeats('P1', 22, new Set(['4C']));

  const b2Res = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${userA.token}` },
    body: {
      flightId: origFlight._id.toString(),
      travelClass: 'economy',
      seatNumbers: ['8A', '8B'],
      passengerDetails: [
        { fullName: 'Pax One', age: 28, gender: 'Male', seatNo: '8A' },
        { fullName: 'Pax Two', age: 26, gender: 'Female', seatNo: '8B' },
      ],
      contactInfo: { email: userA.user.email, phone: '9876543210' },
    },
  });
  assert.equal(b2Res.status, 201);
  cleanupBookingIds.push(b2Res.json.booking._id);
  await confirmBookingDevDemoOnly({ bookingId: b2Res.json.booking._id, userId: userA.user.id });

  await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${origFlight._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  const offer = await RebookingOffer.findOne({ bookingId: b2Res.json.booking._id });
  offer.alternatives.push({
    flightId: partialAlt._id,
    airline: partialAlt.airline,
    flightNumber: partialAlt.flightNumber,
    source: partialAlt.source,
    destination: partialAlt.destination,
    departureTime: partialAlt.departureTime,
    arrivalTime: partialAlt.arrivalTime,
    duration: partialAlt.duration,
    stops: 0,
    farePerPassenger: 3400,
    fareDifference: 0,
  });
  await offer.save();

  const failAccept = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/rebooking-offers/${offer._id}/accept`,
    headers: { Authorization: `Bearer ${userA.token}` },
    body: { flightId: partialAlt._id.toString() },
  });
  assert.equal(failAccept.status, 409);
  assert.equal(failAccept.json.error.code, 'INSUFFICIENT_SEATS');

  const altSeat4C = await Seat.findOne({ flightId: partialAlt._id, seatNo: '4C' }).lean();
  assert.equal(altSeat4C.status, 'AVAILABLE');
  const oldSeats = await Seat.find({ flightId: origFlight._id, seatNo: { $in: ['8A', '8B'] } }).lean();
  assert.ok(oldSeats.every((s) => s.status === 'BOOKED' && s.bookingId.toString() === b2Res.json.booking._id));
  const offerAfter = await RebookingOffer.findById(offer._id).lean();
  assert.equal(offerAfter.status, 'PENDING');
});
