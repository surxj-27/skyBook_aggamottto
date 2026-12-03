import express from 'express';
import QRCode from 'qrcode';
import { authenticate } from '../middleware/auth.js';
import { Booking } from '../models/Booking.js';
import { Flight } from '../models/Flight.js';
import { getAirportByCode } from '../data/airports.js';
import {
  cancelUserBooking,
  releaseBookingHold,
  reserveSeatsAndCreateBooking,
} from '../services/bookingService.js';
import { streamBoardingPassPdf, streamETicketPdf } from '../services/ticketService.js';
import { AppError, asyncHandler } from '../utils/errors.js';

const router = express.Router();

// All booking routes require authenticated user
router.use(authenticate);

function ensureBookingAccess(booking, user) {
  if (user.role !== 'admin' && booking.userId.toString() !== user.id) {
    throw new AppError('You do not have permission to access this booking', 403, 'FORBIDDEN');
  }
}

function enrichBooking(bookingDoc) {
  const b = bookingDoc.toObject ? bookingDoc.toObject() : bookingDoc;
  if (b.flightId && typeof b.flightId === 'object') {
    b.flight = {
      ...b.flightId,
      sourceAirport: getAirportByCode(b.flightId.source),
      destinationAirport: getAirportByCode(b.flightId.destination),
    };
  }
  return b;
}

// POST /api/bookings/reserve — Hold seats atomically & create PENDING_PAYMENT booking
router.post(
  '/reserve',
  asyncHandler(async (req, res) => {
    const { flightId, travelClass, seatNumbers, passengerDetails, contactInfo } = req.body || {};

    if (!flightId || !['economy', 'business'].includes(travelClass)) {
      throw new AppError('Valid flightId and travelClass are required', 400, 'VALIDATION_ERROR');
    }

    const booking = await reserveSeatsAndCreateBooking({
      userId: req.user._id,
      flightId,
      travelClass,
      seatNumbers,
      passengerDetails,
      contactInfo,
    });

    const populated = await Booking.findById(booking._id).populate('flightId');

    res.status(201).json({
      success: true,
      booking: enrichBooking(populated),
    });
  })
);

// GET /api/bookings/my — List authenticated passenger's bookings
router.get(
  '/my',
  asyncHandler(async (req, res) => {
    const bookings = await Booking.find({ userId: req.user._id })
      .populate('flightId')
      .populate('paymentId')
      .sort({ createdAt: -1 });

    const now = new Date();
    const enriched = bookings.map((b) => {
      const obj = enrichBooking(b);
      const depTime = obj.flight?.departureTime ? new Date(obj.flight.departureTime) : null;
      obj.tripCategory =
        obj.bookingStatus === 'CONFIRMED' && depTime && depTime >= now ? 'upcoming' : 'previous';
      return obj;
    });

    res.json({
      success: true,
      bookings: enriched,
    });
  })
);

// GET /api/bookings/pnr/:pnr — Look up booking by PNR (owner or admin only)
router.get(
  '/pnr/:pnr',
  asyncHandler(async (req, res) => {
    const pnr = String(req.params.pnr || '').trim().toUpperCase();
    const booking = await Booking.findOne({ pnr })
      .populate('flightId')
      .populate('paymentId');

    if (!booking) {
      throw new AppError(`No confirmed booking found for PNR ${pnr}`, 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    res.json({
      success: true,
      booking: enrichBooking(booking),
    });
  })
);

// GET /api/bookings/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const booking = await Booking.findById(req.params.id)
      .populate('flightId')
      .populate('paymentId');

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    res.json({
      success: true,
      booking: enrichBooking(booking),
    });
  })
);

// POST /api/bookings/:id/release
router.post(
  '/:id/release',
  asyncHandler(async (req, res) => {
    const booking = await releaseBookingHold(
      req.params.id,
      req.user.id,
      req.user.role === 'admin'
    );
    res.json({
      success: true,
      booking,
    });
  })
);

// POST /api/bookings/:id/cancel
router.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const reason = req.body?.reason || 'Cancelled by passenger';
    const booking = await cancelUserBooking({
      bookingId: req.params.id,
      userId: req.user.id,
      isAdmin: req.user.role === 'admin',
      reason,
    });

    const populated = await Booking.findById(booking._id)
      .populate('flightId')
      .populate('paymentId');

    res.json({
      success: true,
      booking: enrichBooking(populated),
    });
  })
);

// POST /api/bookings/:id/checkin — FR-12 Web Check-in
router.post(
  '/:id/checkin',
  asyncHandler(async (req, res) => {
    const booking = await Booking.findById(req.params.id).populate('flightId');
    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    if (booking.bookingStatus !== 'CONFIRMED') {
      throw new AppError(
        'Web check-in is only available for confirmed bookings',
        400,
        'CHECKIN_NOT_ELIGIBLE'
      );
    }

    const flight = booking.flightId;
    if (!flight || flight.status === 'cancelled') {
      throw new AppError('Cannot check in for a cancelled flight', 400, 'FLIGHT_CANCELLED');
    }

    // Optional passenger/seat verification payload from UI
    const { seatNo, passengerName } = req.body || {};
    if (seatNo) {
      const normalized = String(seatNo).trim().toUpperCase();
      const seatMatches = booking.selectedSeats.some((s) => s.seatNo === normalized);
      if (!seatMatches) {
        throw new AppError('Seat number does not match booking records', 400, 'SEAT_MISMATCH');
      }
    }
    if (passengerName) {
      const target = String(passengerName).trim().toLowerCase();
      const nameMatches = booking.passengerDetails.some(
        (p) => p.fullName.toLowerCase() === target
      );
      if (!nameMatches) {
        throw new AppError('Passenger name does not match booking records', 400, 'PASSENGER_MISMATCH');
      }
    }

    if (booking.checkInStatus !== 'CHECKED_IN') {
      booking.checkInStatus = 'CHECKED_IN';
      booking.checkedInAt = new Date();
      booking.boardingGate = booking.boardingGate || flight.gate || 'A12';
      await booking.save();
    }

    const qrPayload = JSON.stringify({
      pnr: booking.pnr,
      flightNumber: flight.flightNumber,
      route: `${flight.source}-${flight.destination}`,
      seats: booking.selectedSeats.map((s) => s.seatNo),
      passengers: booking.passengerDetails.map((p) => p.fullName),
      gate: booking.boardingGate,
      checkedInAt: booking.checkedInAt,
    });

    const qrCodeDataUrl = await QRCode.toDataURL(qrPayload, {
      width: 240,
      margin: 1,
    });

    res.json({
      success: true,
      booking: enrichBooking(booking),
      qrCodeDataUrl,
    });
  })
);

// GET /api/bookings/:id/eticket — Download PDF E-Ticket
router.get(
  '/:id/eticket',
  asyncHandler(async (req, res) => {
    const booking = await Booking.findById(req.params.id).populate('flightId');
    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    if (booking.bookingStatus !== 'CONFIRMED' && booking.bookingStatus !== 'CANCELLED') {
      throw new AppError(
        'E-ticket is only available after payment confirmation',
        400,
        'TICKET_UNAVAILABLE'
      );
    }

    const flight = booking.flightId || (await Flight.findById(booking.flightId));
    await streamETicketPdf({ res, booking, flight });
  })
);

// GET /api/bookings/:id/boarding-pass — Download PDF Boarding Pass with QR Code
router.get(
  '/:id/boarding-pass',
  asyncHandler(async (req, res) => {
    const booking = await Booking.findById(req.params.id).populate('flightId');
    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    if (booking.bookingStatus !== 'CONFIRMED' || booking.checkInStatus !== 'CHECKED_IN') {
      throw new AppError(
        'Boarding pass requires a confirmed booking with completed web check-in',
        400,
        'CHECKIN_REQUIRED'
      );
    }

    const flight = booking.flightId || (await Flight.findById(booking.flightId));
    await streamBoardingPassPdf({ res, booking, flight });
  })
);

export default router;
