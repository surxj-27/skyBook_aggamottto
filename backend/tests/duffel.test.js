import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/db.js';
import { createApp } from '../src/app.js';
import {
  isDuffelConfigured,
  mapDuffelOfferToSearchResult,
  parseIsoDurationToMinutes,
  searchDuffelOffers,
} from '../src/services/duffelService.js';

function invokeExpress(app, { method = 'GET', url = '/' } = {}) {
  return new Promise((resolve, reject) => {
    const req = new Readable({
      read() {
        this.push(null);
      },
    });
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = {};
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
      resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null });
    };

    app.handle(req, res, reject);
  });
}

test('parseIsoDurationToMinutes converts ISO-8601 durations accurately', () => {
  assert.equal(parseIsoDurationToMinutes('PT2H5M'), 125);
  assert.equal(parseIsoDurationToMinutes('PT45M'), 45);
  assert.equal(parseIsoDurationToMinutes('P1DT1H30M'), 1530);
});

test('mapDuffelOfferToSearchResult maps multi-stop offer without claiming MongoDB reservation', () => {
  const offer = {
    id: 'off_mock_12345',
    live_mode: false,
    total_amount: '240.50',
    total_currency: 'USD',
    owner: { name: 'Duffel Airways', iata_code: 'ZZ', logo_symbol_url: 'https://example.com/logo.svg' },
    slices: [
      {
        origin: { iata_code: 'DEL' },
        destination: { iata_code: 'BOM' },
        duration: 'PT3H20M',
        segments: [
          {
            departing_at: '2026-12-10T08:00:00',
            arriving_at: '2026-12-10T09:30:00',
            marketing_carrier: { name: 'Duffel Airways', iata_code: 'ZZ' },
            marketing_carrier_flight_number: '101',
            origin: { iata_code: 'DEL' },
            destination: { iata_code: 'JAI' },
          },
          {
            departing_at: '2026-12-10T10:15:00',
            arriving_at: '2026-12-10T11:20:00',
            marketing_carrier: { name: 'Duffel Airways', iata_code: 'ZZ' },
            marketing_carrier_flight_number: '102',
            origin: { iata_code: 'JAI' },
            destination: { iata_code: 'BOM' },
          },
        ],
      },
    ],
  };

  const mapped = mapDuffelOfferToSearchResult(offer, { travelClass: 'business', passengers: 2 });
  assert.equal(mapped.dataSource, 'duffel_test');
  assert.equal(mapped.isBookableInMongoDb, false);
  assert.equal(mapped.availableSeats, null);
  assert.equal(mapped.airline, 'Duffel Airways');
  assert.equal(mapped.flightNumber, 'ZZ-101 (+1)');
  assert.equal(mapped.stops, 1);
  assert.equal(mapped.duration, 200);
  assert.equal(mapped.totalAmount, 240.5);
  assert.equal(mapped.fare, 120.25);
  assert.equal(mapped.currency, 'USD');
  assert.equal(mapped.travelClass, 'business');
});

test('searchDuffelOffers handles missing token, API error, and network failure cleanly', async () => {
  await assert.rejects(
    () =>
      searchDuffelOffers({
        source: 'DEL',
        destination: 'BOM',
        date: '2026-12-10',
        token: '',
      }),
    (err) => err.statusCode === 503 && err.code === 'DUFFEL_NOT_CONFIGURED'
  );

  await assert.rejects(
    () =>
      searchDuffelOffers({
        source: 'DEL',
        destination: 'BOM',
        date: '2026-12-10',
        token: 'duffel_test_fake',
        fetchFn: async () => ({
          ok: false,
          status: 422,
          json: async () => ({ errors: [{ code: 'validation_error', message: 'Invalid route' }] }),
        }),
      }),
    (err) => err.statusCode === 400 && err.code === 'DUFFEL_API_ERROR'
  );

  await assert.rejects(
    () =>
      searchDuffelOffers({
        source: 'DEL',
        destination: 'BOM',
        date: '2026-12-10',
        token: 'duffel_test_fake',
        fetchFn: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    (err) => err.statusCode === 502 && err.code === 'DUFFEL_NETWORK_ERROR'
  );
});

test('Live Duffel Test Mode search API and Demo MongoDB fallback remain strictly separated', async (t) => {
  assert.equal(isDuffelConfigured(), true, 'DUFFEL_ACCESS_TOKEN must be configured in backend/.env');

  await connectDatabase();
  t.after(async () => {
    await mongoose.disconnect();
  });

  const app = createApp();

  // 1. Live Duffel Test Mode request (origin, destination, date, 2 passengers, business class)
  const liveRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/search?source=DEL&destination=BOM&date=2026-12-10&passengers=2&travelClass=business&mode=duffel&sortBy=cheapest',
  });

  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.json.success, true);
  assert.equal(liveRes.json.dataSource, 'duffel_test');
  assert.equal(liveRes.json.isFallback, false);
  assert.ok(liveRes.json.count > 0, 'Expected live Duffel Test Mode offers');

  // Verify NO simulated MongoDB flights are mixed into live results
  for (const item of liveRes.json.flights) {
    assert.equal(item.dataSource, 'duffel_test');
    assert.equal(item.isBookableInMongoDb, false);
    assert.equal(item.availableSeats, null);
    assert.ok(item.airline);
    assert.ok(item.flightNumber);
    assert.ok(item.departureTime);
    assert.ok(item.arrivalTime);
    assert.ok(item.duration > 0);
    assert.ok(item.fare > 0);
    assert.ok(item.currency);
    assert.equal(item.travelClass, 'business');
  }

  // 2. Demo MongoDB search remains clearly separated and intact
  const demoRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/search?source=DEL&destination=BOM&date=2026-12-04&passengers=1&travelClass=economy&mode=demo',
  });

  assert.equal(demoRes.status, 200);
  assert.equal(demoRes.json.dataSource, 'demo_mongodb');
  assert.equal(demoRes.json.isFallback, false);
  assert.equal(demoRes.json.count, 5);
  assert.ok(demoRes.json.flights.every((f) => f.dataSource === 'demo_mongodb' && f.isBookableInMongoDb === true));

  // 3. Auto mode with an invalid past/far-out Duffel failure or invalid mode check
  const badModeRes = await invokeExpress(app, {
    method: 'GET',
    url: '/api/flights/search?source=DEL&destination=BOM&date=2026-12-10&mode=invalid',
  });
  assert.equal(badModeRes.status, 400);
});
