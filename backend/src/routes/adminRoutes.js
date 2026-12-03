import express from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { Flight } from '../models/Flight.js';
import { Seat } from '../models/Seat.js';
import { Booking } from '../models/Booking.js';
import { Payment } from '../models/Payment.js';
import { buildSeatsForFlight } from '../utils/seatGenerator.js';
import { cancelUserBooking } from '../services/bookingService.js';
import { runWithTransaction } from '../utils/dbTransaction.js';
import { AppError, asyncHandler } from '../utils/errors.js';

const router = express.Router();

// Protect all admin routes with JWT authentication and admin RBAC
router.use(authenticate, requireRole('admin'));

// GET /api/admin/flights — All flights with live load factor stats
router.get(
  '/flights',
  asyncHandler(async (req, res) => {
    const flights = await Flight.find().sort({ departureTime: 1 }).lean();
    const now = new Date();

    const seatStats = await Seat.aggregate([
      {
        $group: {
          _id: '$flightId',
          totalSeats: { $sum: 1 },
          bookedSeats: {
            $sum: { $cond: [{ $eq: ['$status', 'BOOKED'] }, 1, 0] },
          },
          heldSeats: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$status', 'HELD'] },
                    { $gt: ['$holdExpiresAt', now] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);

    const statsMap = new Map(seatStats.map((s) => [s._id.toString(), s]));

    const enriched = flights.map((flight) => {
      const stats = statsMap.get(flight._id.toString()) || {
        totalSeats: 0,
        bookedSeats: 0,
        heldSeats: 0,
      };
      const loadFactor =
        stats.totalSeats > 0
          ? Number(((stats.bookedSeats / stats.totalSeats) * 100).toFixed(1))
          : 0;
      return {
        ...flight,
        totalSeats: stats.totalSeats,
        bookedSeats: stats.bookedSeats,
        heldSeats: stats.heldSeats,
        availableSeats: stats.totalSeats - stats.bookedSeats - stats.heldSeats,
        loadFactor,
      };
    });

    res.json({
      success: true,
      flights: enriched,
    });
  })
);

// POST /api/admin/flights — Create a new flight and generate its seat inventory
router.post(
  '/flights',
  asyncHandler(async (req, res) => {
    const {
      airline,
      flightNumber,
      source,
      destination,
      departureTime,
      arrivalTime,
      stops = 0,
      economyFare,
      businessFare,
      gate = 'A12',
      terminal = 'T1',
      aircraft = 'Airbus A320neo',
    } = req.body || {};

    if (!airline || !flightNumber || !source || !destination || !departureTime || !arrivalTime) {
      throw new AppError('All flight schedule fields are required', 400, 'VALIDATION_ERROR');
    }

    const src = String(source).trim().toUpperCase();
    const dst = String(destination).trim().toUpperCase();
    if (src === dst) {
      throw new AppError('Source and destination must be different', 400, 'VALIDATION_ERROR');
    }

    const dep = new Date(departureTime);
    const arr = new Date(arrivalTime);
    if (Number.isNaN(dep.getTime()) || Number.isNaN(arr.getTime()) || arr <= dep) {
      throw new AppError('Arrival time must be after departure time', 400, 'VALIDATION_ERROR');
    }

    const duration = Math.round((arr.getTime() - dep.getTime()) / (60 * 1000));
    const eco = Number(economyFare);
    const biz = Number(businessFare);
    if (!Number.isFinite(eco) || eco < 500 || !Number.isFinite(biz) || biz < 1000) {
      throw new AppError('Valid economy and business fares are required', 400, 'VALIDATION_ERROR');
    }

    let createdFlightId = null;

    const compensate = async () => {
      if (createdFlightId) {
        await Seat.deleteMany({ flightId: createdFlightId });
        await Flight.deleteOne({ _id: createdFlightId });
      }
    };

    const createdFlight = await runWithTransaction(async (session) => {
      const [flight] = await Flight.create(
        [
          {
            airline: String(airline).trim(),
            flightNumber: String(flightNumber).trim().toUpperCase(),
            source: src,
            destination: dst,
            departureTime: dep,
            arrivalTime: arr,
            duration,
            stops: Number(stops) || 0,
            fares: { economy: eco, business: biz },
            travelClasses: ['economy', 'business'],
            status: 'scheduled',
            gate: String(gate).trim(),
            terminal: String(terminal).trim(),
            aircraft: String(aircraft).trim(),
          },
        ],
        session ? { session } : {}
      );

      createdFlightId = flight._id;
      const seats = buildSeatsForFlight(flight._id);
      await Seat.insertMany(seats, session ? { session } : {});
      return flight;
    }, compensate);

    res.status(201).json({
      success: true,
      flight: createdFlight,
    });
  })
);

// PATCH /api/admin/flights/:id/fare — Update economy & business fares
router.patch(
  '/flights/:id/fare',
  asyncHandler(async (req, res) => {
    const { economy, business } = req.body || {};
    const flight = await Flight.findById(req.params.id);
    if (!flight) {
      throw new AppError('Flight not found', 404, 'FLIGHT_NOT_FOUND');
    }

    if (economy !== undefined) {
      const eco = Number(economy);
      if (!Number.isFinite(eco) || eco < 500) {
        throw new AppError('Invalid economy fare', 400, 'VALIDATION_ERROR');
      }
      flight.fares.economy = eco;
    }

    if (business !== undefined) {
      const biz = Number(business);
      if (!Number.isFinite(biz) || biz < 1000) {
        throw new AppError('Invalid business fare', 400, 'VALIDATION_ERROR');
      }
      flight.fares.business = biz;
    }

    await flight.save();

    res.json({
      success: true,
      flight,
    });
  })
);

// PATCH /api/admin/flights/:id/cancel — Cancel flight and refund/release associated bookings
router.patch(
  '/flights/:id/cancel',
  asyncHandler(async (req, res) => {
    const { updatedFlight, affectedBookings } = await runWithTransaction(async (session) => {
      const flightQuery = Flight.findById(req.params.id);
      if (session) flightQuery.session(session);
      const flight = await flightQuery;

      if (!flight) {
        throw new AppError('Flight not found', 404, 'FLIGHT_NOT_FOUND');
      }
      if (flight.status === 'cancelled') {
        throw new AppError('Flight is already cancelled', 400, 'ALREADY_CANCELLED');
      }

      flight.status = 'cancelled';
      await flight.save(session ? { session } : {});

      const bookingsQuery = Booking.find({
        flightId: flight._id,
        bookingStatus: { $in: ['CONFIRMED', 'PENDING_PAYMENT', 'PAYMENT_FAILED'] },
      });
      if (session) bookingsQuery.session(session);
      const activeBookings = await bookingsQuery;

      let count = 0;
      for (const booking of activeBookings) {
        const wasConfirmed = booking.bookingStatus === 'CONFIRMED';
        booking.bookingStatus = 'CANCELLED';
        booking.cancellationReason = 'Flight cancelled by airline administrator';
        booking.cancelledAt = new Date();
        booking.holdExpiresAt = null;
        if (wasConfirmed) {
          booking.refundStatus = 'PROCESSED';
          booking.refundAmount = booking.totalFare;
          if (booking.paymentId) {
            await Payment.findByIdAndUpdate(
              booking.paymentId,
              { $set: { paymentStatus: 'REFUNDED' } },
              session ? { session } : {}
            );
          }
        }
        await booking.save(session ? { session } : {});
        count += 1;
      }

      await Seat.updateMany(
        { flightId: flight._id },
        {
          $set: {
            status: 'AVAILABLE',
            holdExpiresAt: null,
            heldBy: null,
            bookingId: null,
          },
        },
        session ? { session } : {}
      );

      return { updatedFlight: flight, affectedBookings: count };
    });

    res.json({
      success: true,
      flight: updatedFlight,
      affectedBookings,
    });
  })
);

// GET /api/admin/bookings — View all bookings across passengers
router.get(
  '/bookings',
  asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.status) {
      filter.bookingStatus = String(req.query.status).toUpperCase();
    }
    if (req.query.flightId) {
      filter.flightId = req.query.flightId;
    }

    const bookings = await Booking.find(filter)
      .populate('userId', 'name email role')
      .populate('flightId', 'airline flightNumber source destination departureTime arrivalTime status')
      .populate('paymentId', 'razorpayOrderId razorpayPaymentId paymentStatus amount verifiedAt')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.json({
      success: true,
      bookings,
    });
  })
);

// POST /api/admin/bookings/:id/cancel — Admin cancel & refund any booking
router.post(
  '/bookings/:id/cancel',
  asyncHandler(async (req, res) => {
    const booking = await cancelUserBooking({
      bookingId: req.params.id,
      userId: req.user.id,
      isAdmin: true,
      reason: req.body?.reason || 'Cancelled by airline administrator',
    });

    res.json({
      success: true,
      booking,
    });
  })
);

// GET /api/admin/analytics — Load factor & Revenue per route
router.get(
  '/analytics',
  asyncHandler(async (req, res) => {
    const [
      totalFlights,
      cancelledFlights,
      totalBookings,
      confirmedBookings,
      cancelledBookings,
      checkedInCount,
      seatAgg,
      routeRevenueAgg,
    ] = await Promise.all([
      Flight.countDocuments(),
      Flight.countDocuments({ status: 'cancelled' }),
      Booking.countDocuments(),
      Booking.countDocuments({ bookingStatus: 'CONFIRMED' }),
      Booking.countDocuments({ bookingStatus: 'CANCELLED' }),
      Booking.countDocuments({ bookingStatus: 'CONFIRMED', checkInStatus: 'CHECKED_IN' }),
      Seat.aggregate([
        {
          $group: {
            _id: null,
            totalSeats: { $sum: 1 },
            bookedSeats: {
              $sum: { $cond: [{ $eq: ['$status', 'BOOKED'] }, 1, 0] },
            },
          },
        },
      ]),
      Booking.aggregate([
        { $match: { bookingStatus: 'CONFIRMED' } },
        {
          $lookup: {
            from: 'flights',
            localField: 'flightId',
            foreignField: '_id',
            as: 'flight',
          },
        },
        { $unwind: '$flight' },
        {
          $group: {
            _id: { source: '$flight.source', destination: '$flight.destination' },
            revenue: { $sum: '$totalFare' },
            bookings: { $sum: 1 },
            passengers: { $sum: { $size: '$selectedSeats' } },
          },
        },
        { $sort: { revenue: -1 } },
      ]),
    ]);

    const seatSummary = seatAgg[0] || { totalSeats: 0, bookedSeats: 0 };
    const overallLoadFactor =
      seatSummary.totalSeats > 0
        ? Number(((seatSummary.bookedSeats / seatSummary.totalSeats) * 100).toFixed(2))
        : 0;

    const revenuePerRoute = routeRevenueAgg.map((item) => ({
      route: `${item._id.source} → ${item._id.destination}`,
      source: item._id.source,
      destination: item._id.destination,
      revenue: item.revenue,
      bookings: item.bookings,
      passengers: item.passengers,
    }));

    const totalRevenue = revenuePerRoute.reduce((sum, r) => sum + r.revenue, 0);

    res.json({
      success: true,
      analytics: {
        totalFlights,
        activeFlights: totalFlights - cancelledFlights,
        cancelledFlights,
        totalBookings,
        confirmedBookings,
        cancelledBookings,
        checkedInCount,
        totalRevenue,
        overallLoadFactor,
        totalSeats: seatSummary.totalSeats,
        bookedSeats: seatSummary.bookedSeats,
        revenuePerRoute,
      },
    });
  })
);

export default router;
