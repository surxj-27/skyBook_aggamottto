import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { buildSeatsForFlight } from '../src/utils/seatGenerator.js';
import { calculateFareBreakdown } from '../src/utils/fareCalculator.js';
import { randomPnrCode } from '../src/utils/pnr.js';
import { verifyRazorpaySignature } from '../src/services/paymentService.js';
import { createApp } from '../src/app.js';
import { requireRole, signAuthToken } from '../src/middleware/auth.js';
import { Seat } from '../src/models/Seat.js';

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
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}),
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

test('seatGenerator creates 84 unique seats with accurate class and pricing', () => {
  const seats = buildSeatsForFlight('507f1f77bcf86cd799439011');
  assert.equal(seats.length, 84);

  const uniqueNos = new Set(seats.map((s) => s.seatNo));
  assert.equal(uniqueNos.size, 84);

  const businessSeats = seats.filter((s) => s.class === 'business');
  const economySeats = seats.filter((s) => s.class === 'economy');
  assert.equal(businessSeats.length, 12);
  assert.equal(economySeats.length, 72);

  const frontRow = economySeats.filter((s) => s.row === 4);
  assert.ok(frontRow.every((s) => s.price === 600));
});

test('Seat schema enforces unique compound index on (flightId, seatNo)', () => {
  const indexes = Seat.schema.indexes();
  const hasUniqueCompound = indexes.some(
    ([fields, options]) =>
      fields.flightId === 1 && fields.seatNo === 1 && options?.unique === true
  );
  assert.equal(hasUniqueCompound, true);
});

test('calculateFareBreakdown computes authoritative base, seat charges, and 12% taxes', () => {
  const flight = { fares: { economy: 5000, business: 14000 } };
  const seats = [
    { seatNo: '4A', price: 600 },
    { seatNo: '5B', price: 0 },
  ];

  const breakdown = calculateFareBreakdown({ flight, seats, travelClass: 'economy' });
  assert.equal(breakdown.baseFare, 10000);
  assert.equal(breakdown.seatCharges, 600);
  assert.equal(breakdown.taxes, Math.round(10600 * 0.12));
  assert.equal(breakdown.totalFare, 10600 + breakdown.taxes);
});

test('randomPnrCode generates 6-character uppercase alphanumeric codes', () => {
  const pnr = randomPnrCode(6);
  assert.match(pnr, /^[A-Z2-9]{6}$/);
});

test('verifyRazorpaySignature validates HMAC-SHA256 strictly', () => {
  const secret = 'rzp_test_secret_12345';
  const orderId = 'order_Test123';
  const paymentId = 'pay_Test456';
  const validSig = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  assert.equal(
    verifyRazorpaySignature({ orderId, paymentId, signature: validSig, secret }),
    true
  );
  assert.equal(
    verifyRazorpaySignature({ orderId, paymentId, signature: `${validSig.slice(0, -1)}0`, secret }),
    false
  );
  assert.equal(
    verifyRazorpaySignature({ orderId, paymentId, signature: 'short', secret }),
    false
  );
});

test('requireRole middleware returns 403 for passenger role on admin route', () => {
  const guard = requireRole('admin');
  let capturedErr = null;
  guard({ user: { id: 'u1', role: 'passenger' } }, {}, (err) => {
    capturedErr = err;
  });
  assert.equal(capturedErr?.statusCode, 403);
});

test('Express app enforces health, airport autocomplete, 401 auth guard, and 403 public admin block', async () => {
  const app = createApp();

  const healthRes = await invokeExpress(app, { method: 'GET', url: '/api/health' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json.success, true);

  const airportRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/airports?q=DEL',
  });
  assert.equal(airportRes.status, 200);
  assert.ok(airportRes.json.airports.some((a) => a.code === 'DEL'));

  // Protected route without token -> 401
  const unauthBooking = await invokeExpress(app, { method: 'GET', url: '/api/bookings/my' });
  assert.equal(unauthBooking.status, 401);

  // Protected admin route without token -> 401
  const unauthAdmin = await invokeExpress(app, { method: 'GET', url: '/api/admin/analytics' });
  assert.equal(unauthAdmin.status, 401);

  // Invalid bearer token -> 401
  const badToken = await invokeExpress(app, {
    method: 'GET',
    url: '/api/bookings/my',
    headers: { Authorization: 'Bearer invalid.jwt.token' },
  });
  assert.equal(badToken.status, 401);

  // Public admin registration attempt -> 403
  const adminRegRes = await invokeExpress(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Attacker',
      email: 'attacker@example.com',
      password: 'password123',
      role: 'admin',
    },
  });
  assert.equal(adminRegRes.status, 403);

  // signAuthToken creates valid JWT string
  const token = signAuthToken({
    _id: '507f1f77bcf86cd799439011',
    role: 'passenger',
    email: 'test@skybook.in',
  });
  assert.equal(token.split('.').length, 3);
});
