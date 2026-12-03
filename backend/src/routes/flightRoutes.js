import express from 'express';
import { Flight } from '../models/Flight.js';
import { Seat } from '../models/Seat.js';
import { getAirportByCode, searchAirports } from '../data/airports.js';
import { AppError, asyncHandler } from '../utils/errors.js';

const router = express.Router();

const getTimeWindow = (date) => {
  const hour = new Date(date).getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  return 'night';
};

const classifyFareInsight = (fare, routeFares) => {
  if (!routeFares || routeFares.length === 0) return 'Typical';
  const sorted = [...routeFares].sort((a, b) => a - b);
  const lowThreshold = sorted[Math.floor((sorted.length - 1) * 0.3)];
  const highThreshold = sorted[Math.floor((sorted.length - 1) * 0.7)];
  if (fare <= lowThreshold) return 'Low';
  if (fare >= highThreshold && highThreshold > lowThreshold) return 'High';
  return 'Typical';
};

// GET /api/flights/airports?q=del
router.get('/airports', (req, res) => {
  const results = searchAirports(req.query.q || '');
  res.json({
    success: true,
    airports: results,
  });
});

// GET /api/flights/fare-calendar
router.get(
  '/fare-calendar',
  asyncHandler(async (req, res) => {
    const source = String(req.query.source || '').trim().toUpperCase();
    const destination = String(req.query.destination || '').trim().toUpperCase();
    const travelClass = req.query.travelClass === 'business' ? 'business' : 'economy';
    const days = Math.min(Math.max(Number(req.query.days) || 15, 7), 45);

    if (!source || !destination || source === destination) {
      throw new AppError(
        'Valid distinct source and destination airport codes are required',
        400,
        'VALIDATION_ERROR'
      );
    }

    const startDate = new Date();
    startDate.setHours(0, 0, 0, 0);
    const endDate = new Date(startDate.getTime() + days * 24 * 60 * 60 * 1000);

    const flights = await Flight.find({
      source,
      destination,
      status: { $ne: 'cancelled' },
      travelClasses: travelClass,
      departureTime: { $gte: new Date(), $lte: endDate },
    }).lean();

    const byDate = new Map();
    for (const flight of flights) {
      const d = new Date(flight.departureTime);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      const fare = flight.fares?.[travelClass] || 0;
      const existing = byDate.get(dateKey);
      if (!existing || fare < existing.cheapestFare) {
        byDate.set(dateKey, {
          date: dateKey,
          cheapestFare: fare,
          flightCount: (existing?.flightCount || 0) + 1,
          airline: flight.airline,
          flightNumber: flight.flightNumber,
        });
      } else {
        existing.flightCount += 1;
      }
    }

    const allCheapest = Array.from(byDate.values()).map((item) => item.cheapestFare);
    const calendar = [];

    for (let i = 0; i < days; i += 1) {
      const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
      const entry = byDate.get(dateKey);
      calendar.push({
        date: dateKey,
        cheapestFare: entry ? entry.cheapestFare : null,
        flightCount: entry ? entry.flightCount : 0,
        airline: entry?.airline || null,
        flightNumber: entry?.flightNumber || null,
        insight: entry ? classifyFareInsight(entry.cheapestFare, allCheapest) : null,
      });
    }

    const sortedFares = [...allCheapest].sort((a, b) => a - b);
    const summary =
      sortedFares.length > 0
        ? {
            lowestFare: sortedFares[0],
            typicalFare: sortedFares[Math.floor(sortedFares.length / 2)],
            highestFare: sortedFares[sortedFares.length - 1],
          }
        : null;

    res.json({
      success: true,
      source,
      destination,
      travelClass,
      summary,
      calendar,
      scopeNote:
        'Fare insights compare prices only within the prepared SkyBook dataset and do not represent live market-wide airline prices.',
    });
  })
);

// GET /api/flights/search
router.get(
  '/search',
  asyncHandler(async (req, res) => {
    const source = String(req.query.source || '').trim().toUpperCase();
    const destination = String(req.query.destination || '').trim().toUpperCase();
    const dateStr = String(req.query.date || '').trim();
    const passengers = Math.max(Number(req.query.passengers) || 1, 1);
    const travelClass = req.query.travelClass === 'business' ? 'business' : 'economy';

    if (!source || !destination || !dateStr) {
      throw new AppError(
        'source, destination, and date are required search parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    if (source === destination) {
      throw new AppError('Departure and arrival airports must be different', 400, 'VALIDATION_ERROR');
    }

    const [year, month, day] = dateStr.split('-').map(Number);
    if (!year || !month || !day) {
      throw new AppError('Invalid date format. Expected YYYY-MM-DD', 400, 'VALIDATION_ERROR');
    }

    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day, 23, 59, 59, 999);
    const now = new Date();

    const matchedFlights = await Flight.find({
      source,
      destination,
      status: { $ne: 'cancelled' },
      travelClasses: travelClass,
      departureTime: {
        $gte: dayStart > now ? dayStart : now,
        $lte: dayEnd,
      },
    }).lean();

    // Fetch route baseline fares across dataset for Price Insight labels
    const routeFlights = await Flight.find({
      source,
      destination,
      status: { $ne: 'cancelled' },
      travelClasses: travelClass,
      departureTime: { $gte: now },
    })
      .select('fares')
      .lean();
    const routeFares = routeFlights.map((f) => f.fares?.[travelClass]).filter(Boolean);

    const flightIds = matchedFlights.map((f) => f._id);
    const seatCountsRaw = await Seat.aggregate([
      {
        $match: {
          flightId: { $in: flightIds },
          class: travelClass,
          $or: [{ status: 'AVAILABLE' }, { status: 'HELD', holdExpiresAt: { $lte: now } }],
        },
      },
      {
        $group: {
          _id: '$flightId',
          availableSeats: { $sum: 1 },
        },
      },
    ]);

    const seatCountMap = new Map(seatCountsRaw.map((s) => [s._id.toString(), s.availableSeats]));

    const enriched = matchedFlights
      .map((flight) => {
        const availableSeats = seatCountMap.get(flight._id.toString()) || 0;
        const fare = flight.fares?.[travelClass] || 0;
        return {
          ...flight,
          travelClass,
          fare,
          availableSeats,
          priceInsight: classifyFareInsight(fare, routeFares),
          sourceAirport: getAirportByCode(flight.source),
          destinationAirport: getAirportByCode(flight.destination),
          departureWindow: getTimeWindow(flight.departureTime),
          arrivalWindow: getTimeWindow(flight.arrivalTime),
        };
      })
      .filter((flight) => flight.availableSeats >= passengers);

    // Compute facets before applying filters
    const airlines = [...new Set(enriched.map((f) => f.airline))].sort();
    const faresList = enriched.map((f) => f.fare);
    const facets = {
      airlines,
      minPrice: faresList.length ? Math.min(...faresList) : 0,
      maxPrice: faresList.length ? Math.max(...faresList) : 0,
      stopsOptions: [...new Set(enriched.map((f) => f.stops))].sort((a, b) => a - b),
    };

    // Apply optional filters
    let filtered = [...enriched];

    if (req.query.airline) {
      const allowedAirlines = String(req.query.airline)
        .split(',')
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean);
      if (allowedAirlines.length > 0) {
        filtered = filtered.filter((f) => allowedAirlines.includes(f.airline.toLowerCase()));
      }
    }

    if (req.query.stops !== undefined && req.query.stops !== '') {
      const stopValues = String(req.query.stops)
        .split(',')
        .map((s) => s.trim());
      filtered = filtered.filter((f) => {
        if (stopValues.includes('2+') && f.stops >= 2) return true;
        return stopValues.includes(String(f.stops));
      });
    }

    if (req.query.minPrice !== undefined && req.query.minPrice !== '') {
      const minP = Number(req.query.minPrice);
      if (Number.isFinite(minP)) filtered = filtered.filter((f) => f.fare >= minP);
    }

    if (req.query.maxPrice !== undefined && req.query.maxPrice !== '') {
      const maxP = Number(req.query.maxPrice);
      if (Number.isFinite(maxP)) filtered = filtered.filter((f) => f.fare <= maxP);
    }

    if (req.query.departureWindow) {
      const windows = String(req.query.departureWindow)
        .split(',')
        .map((w) => w.trim().toLowerCase());
      filtered = filtered.filter((f) => windows.includes(f.departureWindow));
    }

    if (req.query.arrivalWindow) {
      const windows = String(req.query.arrivalWindow)
        .split(',')
        .map((w) => w.trim().toLowerCase());
      filtered = filtered.filter((f) => windows.includes(f.arrivalWindow));
    }

    // Apply sorting
    const sortBy = String(req.query.sortBy || 'cheapest').toLowerCase();
    if (sortBy === 'fastest') {
      filtered.sort((a, b) => a.duration - b.duration || a.fare - b.fare);
    } else if (sortBy === 'earliest') {
      filtered.sort(
        (a, b) => new Date(a.departureTime) - new Date(b.departureTime) || a.fare - b.fare
      );
    } else {
      filtered.sort((a, b) => a.fare - b.fare || a.duration - b.duration);
    }

    res.json({
      success: true,
      count: filtered.length,
      facets,
      flights: filtered,
    });
  })
);

// GET /api/flights/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const flight = await Flight.findById(req.params.id).lean();
    if (!flight) {
      throw new AppError('Flight not found', 404, 'FLIGHT_NOT_FOUND');
    }

    const now = new Date();
    const seats = await Seat.find({ flightId: flight._id }).lean();
    const availableByClass = { economy: 0, business: 0 };

    for (const s of seats) {
      const isAvailable =
        s.status === 'AVAILABLE' ||
        (s.status === 'HELD' && s.holdExpiresAt && new Date(s.holdExpiresAt) <= now);
      if (isAvailable) {
        availableByClass[s.class] += 1;
      }
    }

    res.json({
      success: true,
      flight: {
        ...flight,
        sourceAirport: getAirportByCode(flight.source),
        destinationAirport: getAirportByCode(flight.destination),
        availableByClass,
      },
    });
  })
);

// GET /api/flights/:id/seats
router.get(
  '/:id/seats',
  asyncHandler(async (req, res) => {
    const flight = await Flight.findById(req.params.id).lean();
    if (!flight) {
      throw new AppError('Flight not found', 404, 'FLIGHT_NOT_FOUND');
    }

    const now = new Date();
    const rawSeats = await Seat.find({ flightId: flight._id })
      .sort({ row: 1, col: 1 })
      .lean();

    const seats = rawSeats.map((seat) => {
      const isExpiredHold =
        seat.status === 'HELD' && seat.holdExpiresAt && new Date(seat.holdExpiresAt) <= now;
      return {
        _id: seat._id,
        flightId: seat.flightId,
        seatNo: seat.seatNo,
        row: seat.row,
        col: seat.col,
        seatType: seat.seatType,
        class: seat.class,
        price: seat.price,
        status: isExpiredHold ? 'AVAILABLE' : seat.status,
        holdExpiresAt: isExpiredHold ? null : seat.holdExpiresAt,
      };
    });

    res.json({
      success: true,
      flightId: flight._id,
      seats,
    });
  })
);

export default router;
