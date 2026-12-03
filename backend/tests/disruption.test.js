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

async function createTestFlightWithSeats({
  airline = 'DisruptTestAir',
  flightNumber,
  source = 'JAI',
  destination = 'LKO',
  depTime,
  economyFare = 4000,
  businessFare = 11000,
  status = 'scheduled',
  availableEconomyCount = 72,
}) {
  const flight = await Flight.create({
    airline,
    flightNumber,
    source,
    destination,
    departureTime: depTime,
    arrivalTime: new Date(depTime.getTime() + 90 * 60 * 1000),
    duration: 90,
    stops: 0,
    fares: { economy: economyFare, business: businessFare },
    travelClasses: ['economy', 'business'],
    status,
    gate: 'C4',
    terminal: 'T2',
    aircraft: 'Airbus A320neo',
  });

  const seats = buildSeatsForFlight(flight._id);
  let availSeen = 0;
  for (const s of seats) {
    if (s.class === 'economy') {
      if (availSeen >= availableEconomyCount) {
        s.status = 'BOOKED';
      }
      availSeen += 1;
    }
  }
  await Seat.insertMany(seats);
  return flight;
}

test('Flight Disruption & Passenger Rebooking System (all scenarios & concurrency)', async (t) => {
  await connectDatabase();
  const app = createApp();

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
      await RebookingOffer.deleteMany({ originalFlightId: { $in: createdFlightIds } });
      await Seat.deleteMany({ flightId: { $in: createdFlightIds } });
      await Flight.deleteMany({ _id: { $in: createdFlightIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
  });

  // Register 3 test passengers & login Admin
  const ts = Date.now();
  const makeUser = async (tag) => {
    const res = await invokeExpress(app, {
      method: 'POST',
      url: '/api/auth/register',
      body: {
        name: `Disruption Pax ${tag}`,
        email: `disrupt_${tag}_${ts}@skybook.test`,
        password: 'Password@123',
      },
    });
    assert.equal(res.status, 201);
    createdUserIds.push(res.json.user.id);
    return res.json;
  };

  const pax1 = await makeUser('1');
  const pax2 = await makeUser('2');
  const pax3 = await makeUser('3');

  const adminLogin = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'admin@skybook.in', password: 'Admin@123' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.token;

  // Create isolated JAI -> LKO schedule 40 days out so seeded routes never interfere
  const baseDay = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);
  baseDay.setHours(8, 0, 0, 0);

  const origFlight = await createTestFlightWithSeats({
    flightNumber: `DT-100-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime()), // 08:00 same day
  });
  const earlierSameDay = await createTestFlightWithSeats({
    flightNumber: `DT-090-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() - 2 * 60 * 60 * 1000), // 06:00 (before original -> excluded)
  });
  const cancelledAlt = await createTestFlightWithSeats({
    flightNumber: `DT-105-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() + 1 * 60 * 60 * 1000), // 09:00 cancelled -> excluded
    status: 'cancelled',
  });
  const fullAlt = await createTestFlightWithSeats({
    flightNumber: `DT-110-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() + 2 * 60 * 60 * 1000), // 10:00 only 1 seat -> excluded for 2 pax
    availableEconomyCount: 1,
  });
  const sameDayAlt1 = await createTestFlightWithSeats({
    flightNumber: `DT-120-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() + 3 * 60 * 60 * 1000), // 11:00 same day (eligible)
    economyFare: 4400,
  });
  const sameDayAlt2 = await createTestFlightWithSeats({
    flightNumber: `DT-130-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() + 5 * 60 * 60 * 1000), // 13:00 same day (eligible)
  });
  const nextDayAlt = await createTestFlightWithSeats({
    flightNumber: `DT-200-${ts.toString().slice(-4)}`,
    depTime: new Date(baseDay.getTime() + 26 * 60 * 60 * 1000), // next day (lower priority than same day)
  });

  createdFlightIds.push(
    origFlight._id,
    earlierSameDay._id,
    cancelledAlt._id,
    fullAlt._id,
    sameDayAlt1._id,
    sameDayAlt2._id,
    nextDayAlt._id
  );

  // Create 2 CONFIRMED bookings (pax1 with 2 seats, pax2 with 1 seat) and 1 PENDING_PAYMENT booking (pax3)
  const bookAndConfirm = async (user, seatNos, confirm = true) => {
    const reserveRes = await invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${user.token}` },
      body: {
        flightId: origFlight._id.toString(),
        travelClass: 'economy',
        seatNumbers: seatNos,
        passengerDetails: seatNos.map((s, i) => ({
          fullName: `${user.user.name} ${i + 1}`,
          age: 28,
          gender: 'Male',
          seatNo: s,
        })),
        contactInfo: { email: user.user.email, phone: '9876543210' },
      },
    });
    assert.equal(reserveRes.status, 201);
    const bId = reserveRes.json.booking._id;
    createdBookingIds.push(bId);
    if (confirm) {
      const confirmed = await confirmBookingDevDemoOnly({
        bookingId: bId,
        userId: user.user.id,
      });
      return confirmed;
    }
    return reserveRes.json.booking;
  };

  const booking1 = await bookAndConfirm(pax1, ['5A', '5B'], true);
  const booking2 = await bookAndConfirm(pax2, ['6A'], true);
  const booking3Unpaid = await bookAndConfirm(pax3, ['7A'], false);

  const originalPnr1 = booking1.pnr;

  // 1. Admin cancels origFlight -> marked cancelled, only CONFIRMED bookings get offers
  const cancelRes = await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${origFlight._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { reason: 'Weather disruption at JAI' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.json.flight.status, 'cancelled');
  assert.equal(cancelRes.json.affectedConfirmedBookings, 2);
  assert.equal(cancelRes.json.offersCreated, 2);

  // Unpaid booking3 must NOT receive a rebooking offer and must be EXPIRED
  const offerForPax3 = await RebookingOffer.findOne({ bookingId: booking3Unpaid._id }).lean();
  assert.equal(offerForPax3, null);
  const updatedB3 = await Booking.findById(booking3Unpaid._id).lean();
  assert.equal(updatedB3.bookingStatus, 'EXPIRED');

  // 2. Check alternative discovery rules for pax1 (2 seats):
  // Cancelled flight must NOT appear as bookable in flight detail, seats, booking reserve, or search,
  // and must NOT be classified as 'upcoming' in GET /api/bookings/my
  const cancelledDetailRes = await invokeExpress(app, {
    method: 'GET',
    url: `/api/flights/${origFlight._id}`,
  });
  assert.equal(cancelledDetailRes.status, 200);
  assert.equal(cancelledDetailRes.json.flight.isBookable, false);
  assert.deepEqual(cancelledDetailRes.json.flight.availableByClass, { economy: 0, business: 0 });

  const cancelledSeatsRes = await invokeExpress(app, {
    method: 'GET',
    url: `/api/flights/${origFlight._id}/seats`,
  });
  assert.equal(cancelledSeatsRes.status, 400);
  assert.equal(cancelledSeatsRes.json.error.code, 'FLIGHT_CANCELLED');

  const reserveCancelledRes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${pax3.token}` },
    body: {
      flightId: origFlight._id.toString(),
      travelClass: 'economy',
      seatNumbers: ['8A'],
      passengerDetails: [{ fullName: 'Pax Three', age: 25, gender: 'Male', seatNo: '8A' }],
      contactInfo: { email: pax3.user.email, phone: '9876543210' },
    },
  });
  assert.equal(reserveCancelledRes.status, 400);

  const myTripsWhileDisrupted = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/my',
    headers: { Authorization: `Bearer ${pax1.token}` },
  });
  assert.equal(myTripsWhileDisrupted.status, 200);
  const disruptedEntry = myTripsWhileDisrupted.json.bookings.find(
    (b) => b._id.toString() === booking1._id.toString()
  );
  assert.equal(disruptedEntry.tripCategory, 'disrupted');

  // Should prefer same-day flights departing after 08:00 with >=2 seats, sorted by earliest departure, max 3
  // Notice fullAlt (10:00, 1 seat) MUST be excluded for pax1 (2 pax), so alternatives are [sameDayAlt1, sameDayAlt2, nextDayAlt]
  const offers1Res = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/rebooking-offers',
    headers: { Authorization: `Bearer ${pax1.token}` },
  });
  assert.equal(offers1Res.status, 200);
  assert.equal(offers1Res.json.offers.length, 1);
  const offer1 = offers1Res.json.offers[0];
  assert.equal(offer1.status, 'PENDING');
  assert.equal(offer1.alternatives.length, 3);
  assert.deepEqual(
    offer1.alternatives.map((a) => a.flightId.toString()),
    [sameDayAlt1._id.toString(), sameDayAlt2._id.toString(), nextDayAlt._id.toString()]
  );
  assert.equal(offer1.alternatives[0].fareDifference, (4400 - 4000) * 2);

  // Check pax2 (1 seat): fullAlt (10:00, 1 seat) IS eligible for 1 pax!
  const offers2Res = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/rebooking-offers',
    headers: { Authorization: `Bearer ${pax2.token}` },
  });
  const offer2 = offers2Res.json.offers[0];
  assert.equal(offer2.alternatives[0].flightId.toString(), fullAlt._id.toString());

  // 3. Cross-user authorization: pax2 cannot accept or reject pax1's offer (403)
  const crossAccept = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/rebooking-offers/${offer1._id}/accept`,
    headers: { Authorization: `Bearer ${pax2.token}` },
    body: { flightId: sameDayAlt1._id.toString() },
  });
  assert.equal(crossAccept.status, 403);

  const crossReject = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/rebooking-offers/${offer1._id}/reject`,
    headers: { Authorization: `Bearer ${pax2.token}` },
  });
  assert.equal(crossReject.status, 403);

  // 4. Concurrent duplicate acceptance of the SAME offer (pax1 clicks Accept twice simultaneously)
  const [dup1, dup2] = await Promise.all([
    invokeExpress(app, {
      method: 'POST',
      url: `/api/bookings/rebooking-offers/${offer1._id}/accept`,
      headers: { Authorization: `Bearer ${pax1.token}` },
      body: { flightId: sameDayAlt1._id.toString() },
    }),
    invokeExpress(app, {
      method: 'POST',
      url: `/api/bookings/rebooking-offers/${offer1._id}/accept`,
      headers: { Authorization: `Bearer ${pax1.token}` },
      body: { flightId: sameDayAlt1._id.toString() },
    }),
  ]);
  const dupStatuses = [dup1.status, dup2.status].sort();
  assert.deepEqual(dupStatuses, [200, 409]);

  const acceptedResp = dup1.status === 200 ? dup1 : dup2;
  const rebookedBooking1 = acceptedResp.json.booking;
  assert.equal(rebookedBooking1.flightId._id.toString(), sameDayAlt1._id.toString());
  assert.equal(rebookedBooking1.disruptionStatus, 'REBOOKED');
  assert.notEqual(rebookedBooking1.pnr, originalPnr1);
  assert.equal(rebookedBooking1.rebookingHistory.length, 1);
  assert.equal(rebookedBooking1.rebookingHistory[0].previousPnr, originalPnr1);
  assert.deepEqual(rebookedBooking1.rebookingHistory[0].previousSeats, ['5A', '5B']);

  // Old seats on cancelled flight must be released
  const oldSeat5A = await Seat.findOne({ flightId: origFlight._id, seatNo: '5A' }).lean();
  assert.equal(oldSeat5A.status, 'AVAILABLE');

  // After acceptance onto scheduled alternative flight, booking returns to 'upcoming' in My Trips
  const myTripsAfterRebook = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/my',
    headers: { Authorization: `Bearer ${pax1.token}` },
  });
  assert.equal(myTripsAfterRebook.status, 200);
  const rebookedEntry = myTripsAfterRebook.json.bookings.find(
    (b) => b._id.toString() === booking1._id.toString()
  );
  assert.equal(rebookedEntry.tripCategory, 'upcoming');

  // Second-hop disruption: cancelling sameDayAlt1 (already rebooked flight) must create a new PENDING offer without E11000
  const secondCancelRes = await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${sameDayAlt1._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { reason: 'Second disruption on alternative aircraft' },
  });
  assert.equal(secondCancelRes.status, 200);
  assert.equal(secondCancelRes.json.affectedConfirmedBookings, 1);
  assert.equal(secondCancelRes.json.offersCreated, 1);
  assert.equal(secondCancelRes.json.offers[0].status, 'PENDING');
  assert.ok(secondCancelRes.json.offers[0].alternatives.length >= 1);

  // 5. Rejecting an offer preserves the booking without silently cancelling it
  const rejectRes = await invokeExpress(app, {
    method: 'POST',
    url: `/api/bookings/rebooking-offers/${offer2._id}/reject`,
    headers: { Authorization: `Bearer ${pax2.token}` },
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.json.offer.status, 'REJECTED');

  const untouchedBooking2 = await Booking.findById(booking2._id).lean();
  assert.equal(untouchedBooking2.bookingStatus, 'CONFIRMED');
  assert.equal(untouchedBooking2.flightId.toString(), origFlight._id.toString());
  assert.equal(untouchedBooking2.disruptionStatus, 'DISRUPTION_REJECTED');

  // 6. Concurrent acceptance by two different passengers competing for the LAST 1 seat on a shared alternative
  const soloRouteBase = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
  soloRouteBase.setHours(10, 0, 0, 0);
  const flightToCancel2 = await createTestFlightWithSeats({
    flightNumber: `DT-300-${ts.toString().slice(-4)}`,
    source: 'AMD',
    destination: 'PNQ',
    depTime: soloRouteBase,
  });
  const sharedSingleSeatAlt = await createTestFlightWithSeats({
    flightNumber: `DT-301-${ts.toString().slice(-4)}`,
    source: 'AMD',
    destination: 'PNQ',
    depTime: new Date(soloRouteBase.getTime() + 2 * 60 * 60 * 1000),
    availableEconomyCount: 1, // ONLY 1 SEAT LEFT!
  });
  createdFlightIds.push(flightToCancel2._id, sharedSingleSeatAlt._id);

  const bookSolo = async (user, seatNo) => {
    const r = await invokeExpress(app, {
      method: 'POST',
      url: '/api/bookings/reserve',
      headers: { Authorization: `Bearer ${user.token}` },
      body: {
        flightId: flightToCancel2._id.toString(),
        travelClass: 'economy',
        seatNumbers: [seatNo],
        passengerDetails: [{ fullName: user.user.name, age: 30, gender: 'Male', seatNo }],
        contactInfo: { email: user.user.email, phone: '9876543210' },
      },
    });
    assert.equal(r.status, 201);
    createdBookingIds.push(r.json.booking._id);
    return confirmBookingDevDemoOnly({ bookingId: r.json.booking._id, userId: user.user.id });
  };

  await bookSolo(pax1, '5C');
  await bookSolo(pax2, '6C');

  await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${flightToCancel2._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  const o1List = await RebookingOffer.find({
    userId: pax1.user.id,
    originalFlightId: flightToCancel2._id,
  }).lean();
  const o2List = await RebookingOffer.find({
    userId: pax2.user.id,
    originalFlightId: flightToCancel2._id,
  }).lean();

  const [race1, race2] = await Promise.all([
    invokeExpress(app, {
      method: 'POST',
      url: `/api/bookings/rebooking-offers/${o1List[0]._id}/accept`,
      headers: { Authorization: `Bearer ${pax1.token}` },
      body: { flightId: sharedSingleSeatAlt._id.toString() },
    }),
    invokeExpress(app, {
      method: 'POST',
      url: `/api/bookings/rebooking-offers/${o2List[0]._id}/accept`,
      headers: { Authorization: `Bearer ${pax2.token}` },
      body: { flightId: sharedSingleSeatAlt._id.toString() },
    }),
  ]);
  assert.deepEqual([race1.status, race2.status].sort(), [200, 409]);

  // Verify the shared 1-seat alternative flight has ONLY 1 newly booked seat for those two bookings (no double booking!)
  const bookedOnShared = await Seat.countDocuments({
    flightId: sharedSingleSeatAlt._id,
    bookingId: { $ne: null },
  });
  assert.equal(bookedOnShared, 1);

  // 7. No alternative flights scenario + Expired offer handling
  const isolatedBase = new Date(Date.now() + 50 * 24 * 60 * 60 * 1000);
  const isolatedFlight = await createTestFlightWithSeats({
    flightNumber: `DT-400-${ts.toString().slice(-4)}`,
    source: 'GAU',
    destination: 'IXC',
    depTime: isolatedBase,
  });
  createdFlightIds.push(isolatedFlight._id);

  const rIso = await invokeExpress(app, {
    method: 'POST',
    url: '/api/bookings/reserve',
    headers: { Authorization: `Bearer ${pax3.token}` },
    body: {
      flightId: isolatedFlight._id.toString(),
      travelClass: 'economy',
      seatNumbers: ['5D'],
      passengerDetails: [{ fullName: 'Pax Three', age: 24, gender: 'Other', seatNo: '5D' }],
      contactInfo: { email: pax3.user.email, phone: '9876543210' },
    },
  });
  assert.equal(rIso.status, 201);
  createdBookingIds.push(rIso.json.booking._id);
  await confirmBookingDevDemoOnly({ bookingId: rIso.json.booking._id, userId: pax3.user.id });

  const isoCancel = await invokeExpress(app, {
    method: 'PATCH',
    url: `/api/admin/flights/${isolatedFlight._id}/cancel`,
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(isoCancel.status, 200);
  assert.equal(isoCancel.json.offers[0].alternatives.length, 0);

  // Expire that offer and verify sync marks it EXPIRED
  await RebookingOffer.updateOne(
    { _id: isoCancel.json.offers[0]._id },
    { $set: { expiresAt: new Date(Date.now() - 60000) } }
  );
  const pax3OffersRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/rebooking-offers',
    headers: { Authorization: `Bearer ${pax3.token}` },
  });
  assert.equal(pax3OffersRes.status, 200);
  assert.equal(pax3OffersRes.json.offers[0].status, 'EXPIRED');

  // 8. Admin disruptions visibility endpoint
  const adminDisruptionsRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/admin/disruptions',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminDisruptionsRes.status, 200);
  assert.ok(adminDisruptionsRes.json.summary.accepted >= 2);
  assert.ok(adminDisruptionsRes.json.summary.rejected >= 1);
  assert.ok(adminDisruptionsRes.json.summary.expired >= 1);
  assert.ok(adminDisruptionsRes.json.summary.pending >= 1);
});
