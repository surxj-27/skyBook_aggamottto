import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { env } from '../config/env.js';
import { authenticate } from '../middleware/auth.js';
import { Booking } from '../models/Booking.js';
import { Flight } from '../models/Flight.js';
import { getAirportByCode } from '../data/airports.js';
import {
  cancelUserBooking,
  releaseBookingHold,
  reserveSeatsAndCreateBooking,
} from '../services/bookingService.js';
import {
  acceptRebookingOffer,
  getPassengerRebookingOffers,
  rejectRebookingOffer,
} from '../services/disruptionService.js';
import {
  buildSecureQrPayload,
  streamBoardingPassPdf,
  streamETicketPdf,
} from '../services/ticketService.js';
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
      const isCancelledOrDisrupted =
        obj.flight?.status === 'cancelled' ||
        obj.disruptionStatus === 'FLIGHT_CANCELLED' ||
        obj.disruptionStatus === 'DISRUPTION_REJECTED';

      if (obj.bookingStatus === 'CONFIRMED' && !isCancelledOrDisrupted && depTime && depTime >= now) {
        obj.tripCategory = 'upcoming';
      } else if (obj.bookingStatus === 'CONFIRMED' && isCancelledOrDisrupted) {
        obj.tripCategory = 'disrupted';
      } else {
        obj.tripCategory = 'previous';
      }
      return obj;
    });

    res.json({
      success: true,
      bookings: enriched,
    });
  })
);

// GET /api/bookings/rebooking-offers — List passenger's disruption rebooking offers
router.get(
  '/rebooking-offers',
  asyncHandler(async (req, res) => {
    const offers = await getPassengerRebookingOffers(req.user.id);
    res.json({
      success: true,
      offers,
    });
  })
);

// POST /api/bookings/rebooking-offers/:offerId/accept — Accept an alternative flight atomically
router.post(
  '/rebooking-offers/:offerId/accept',
  asyncHandler(async (req, res) => {
    const { flightId } = req.body || {};
    const result = await acceptRebookingOffer({
      offerId: req.params.offerId,
      selectedFlightId: flightId,
      userId: req.user.id,
    });

    res.json({
      success: true,
      message: 'Rebooking confirmed and PNR updated',
      offer: result.offer,
      booking: enrichBooking(result.booking),
    });
  })
);

// POST /api/bookings/rebooking-offers/:offerId/reject — Reject rebooking offer without altering booking
router.post(
  '/rebooking-offers/:offerId/reject',
  asyncHandler(async (req, res) => {
    const result = await rejectRebookingOffer({
      offerId: req.params.offerId,
      userId: req.user.id,
    });

    res.json({
      success: true,
      offer: result.offer,
      nextAction: result.nextAction,
    });
  })
);

function evaluateCheckInEligibility(booking, flight) {
  if (booking.bookingStatus === 'CANCELLED') {
    return {
      eligible: false,
      code: 'BOOKING_CANCELLED',
      message: 'Web check-in is unavailable because this booking has been cancelled.',
    };
  }

  if (booking.bookingStatus !== 'CONFIRMED') {
    return {
      eligible: false,
      code: 'CHECKIN_NOT_ELIGIBLE',
      message: 'Web check-in is only available for confirmed paid bookings.',
    };
  }

  if (!flight || flight.status === 'cancelled') {
    return {
      eligible: false,
      code: 'FLIGHT_CANCELLED',
      message:
        'Check-in is unavailable because this flight was cancelled. Please accept a rebooking offer or cancel for a refund in My Trips.',
    };
  }

  if (
    booking.disruptionStatus === 'FLIGHT_CANCELLED' ||
    booking.disruptionStatus === 'DISRUPTION_REJECTED'
  ) {
    return {
      eligible: false,
      code: 'DISRUPTION_NOT_RESOLVED',
      message:
        'Check-in is unavailable until you accept a rebooking offer for this disrupted flight.',
    };
  }

  const nowMs = Date.now();
  const depMs = new Date(flight.departureTime).getTime();
  const openMs = depMs - env.checkInOpenHoursBefore * 60 * 60 * 1000;
  const closeMs = depMs - env.checkInCloseMinutesBefore * 60 * 1000;

  if (nowMs >= depMs) {
    return {
      eligible: false,
      code: 'CHECKIN_WINDOW_CLOSED',
      message: 'Flight has already departed; web check-in is closed.',
    };
  }

  if (nowMs > closeMs) {
    return {
      eligible: false,
      code: 'CHECKIN_WINDOW_CLOSED',
      message: `Web check-in closed ${env.checkInCloseMinutesBefore} minutes before scheduled departure.`,
    };
  }

  if (nowMs < openMs) {
    const opensAt = new Date(openMs).toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    });
    return {
      eligible: false,
      code: 'CHECKIN_WINDOW_NOT_OPEN',
      message: `Web check-in opens ${env.checkInOpenHoursBefore} hours before departure (opens ${opensAt} IST).`,
    };
  }

  return { eligible: true };
}

// POST /api/bookings/boarding-pass/verify — Verify scanned QR / boarding pass reference
router.post(
  '/boarding-pass/verify',
  asyncHandler(async (req, res) => {
    let ref = req.body?.boardingPassRef;
    let token = req.body?.verificationToken;

    if (req.body?.qrData) {
      let parsed;
      try {
        parsed =
          typeof req.body.qrData === 'string' ? JSON.parse(req.body.qrData) : req.body.qrData;
      } catch {
        throw new AppError('Invalid QR payload format', 400, 'INVALID_QR_PAYLOAD');
      }
      ref = parsed?.ref;
      token = parsed?.token;
    }

    if (!ref || !token) {
      throw new AppError(
        'Boarding pass reference and verification token are required',
        400,
        'VALIDATION_ERROR'
      );
    }

    const booking = await Booking.findOne({
      boardingPassRef: String(ref).trim().toUpperCase(),
    }).populate('flightId');

    if (!booking || !booking.qrVerificationToken) {
      throw new AppError('Boarding pass reference not found', 404, 'BOARDING_PASS_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    const expectedBuf = Buffer.from(booking.qrVerificationToken, 'utf8');
    const actualBuf = Buffer.from(String(token).trim(), 'utf8');
    const tokenValid =
      expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

    if (!tokenValid) {
      throw new AppError('Invalid boarding pass verification token', 400, 'INVALID_QR_TOKEN');
    }

    const flight = booking.flightId;
    const isValid =
      booking.bookingStatus === 'CONFIRMED' &&
      booking.checkInStatus === 'CHECKED_IN' &&
      Boolean(flight) &&
      flight.status !== 'cancelled' &&
      booking.disruptionStatus !== 'FLIGHT_CANCELLED' &&
      booking.disruptionStatus !== 'DISRUPTION_REJECTED';

    res.json({
      success: true,
      valid: isValid,
      boardingPassRef: booking.boardingPassRef,
      pnr: booking.pnr,
      bookingStatus: booking.bookingStatus,
      checkInStatus: booking.checkInStatus,
      flightNumber: flight?.flightNumber || null,
      route: flight ? `${flight.source} -> ${flight.destination}` : null,
      seats: booking.selectedSeats.map((s) => s.seatNo),
      gate: booking.boardingGate || flight?.gate || null,
      terminal: flight?.terminal || null,
      checkedInAt: booking.checkedInAt,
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

    const flight = booking.flightId;
    const eligibility = evaluateCheckInEligibility(booking, flight);
    if (!eligibility.eligible) {
      throw new AppError(eligibility.message, 400, eligibility.code);
    }

    // Idempotent duplicate check-in: return existing boarding pass without regenerating
    if (booking.checkInStatus === 'CHECKED_IN') {
      if (!booking.boardingPassRef || !booking.qrVerificationToken) {
        booking.boardingPassRef =
          booking.boardingPassRef ||
          `BP-${booking.pnr}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        booking.qrVerificationToken =
          booking.qrVerificationToken || `SBV-${crypto.randomBytes(16).toString('hex')}`;
        await booking.save();
      }

      const qrPayload = buildSecureQrPayload(booking);
      const qrCodeDataUrl = await QRCode.toDataURL(qrPayload, { width: 240, margin: 1 });

      return res.json({
        success: true,
        alreadyCheckedIn: true,
        boardingPassRef: booking.boardingPassRef,
        booking: enrichBooking(booking),
        qrPayload,
        qrCodeDataUrl,
      });
    }

    // Require passenger & seat verification for initial check-in
    const { seatNo, passengerName } = req.body || {};
    if (!seatNo || !passengerName) {
      throw new AppError(
        'Passenger name and assigned seat number are required to complete web check-in',
        400,
        'VALIDATION_ERROR'
      );
    }

    const normalizedSeat = String(seatNo).trim().toUpperCase();
    const seatMatches = booking.selectedSeats.some((s) => s.seatNo === normalizedSeat);
    if (!seatMatches) {
      throw new AppError('Seat number does not match booking records', 400, 'SEAT_MISMATCH');
    }

    const targetName = String(passengerName).trim().toLowerCase();
    const nameMatches = booking.passengerDetails.some(
      (p) => p.fullName.toLowerCase() === targetName
    );
    if (!nameMatches) {
      throw new AppError('Passenger name does not match booking records', 400, 'PASSENGER_MISMATCH');
    }

    booking.checkInStatus = 'CHECKED_IN';
    booking.checkedInAt = new Date();
    booking.boardingGate = booking.boardingGate || flight.gate || 'A12';
    booking.boardingPassRef = `BP-${booking.pnr}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    booking.qrVerificationToken = `SBV-${crypto.randomBytes(16).toString('hex')}`;
    await booking.save();

    const qrPayload = buildSecureQrPayload(booking);
    const qrCodeDataUrl = await QRCode.toDataURL(qrPayload, {
      width: 240,
      margin: 1,
    });

    return res.json({
      success: true,
      alreadyCheckedIn: false,
      boardingPassRef: booking.boardingPassRef,
      booking: enrichBooking(booking),
      qrPayload,
      qrCodeDataUrl,
    });
  })
);

// GET /api/bookings/:id/boarding-pass-details — Read-only boarding pass & QR for already checked-in booking
router.get(
  '/:id/boarding-pass-details',
  asyncHandler(async (req, res) => {
    const booking = await Booking.findById(req.params.id).populate('flightId');
    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    ensureBookingAccess(booking, req.user);

    if (booking.bookingStatus !== 'CONFIRMED' || booking.checkInStatus !== 'CHECKED_IN') {
      throw new AppError(
        'Boarding pass details are only available after completing web check-in',
        400,
        'CHECKIN_REQUIRED'
      );
    }

    if (!booking.boardingPassRef || !booking.qrVerificationToken) {
      booking.boardingPassRef =
        booking.boardingPassRef ||
        `BP-${booking.pnr}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      booking.qrVerificationToken =
        booking.qrVerificationToken || `SBV-${crypto.randomBytes(16).toString('hex')}`;
      await booking.save();
    }

    const qrPayload = buildSecureQrPayload(booking);
    const qrCodeDataUrl = await QRCode.toDataURL(qrPayload, { width: 240, margin: 1 });

    res.json({
      success: true,
      boardingPassRef: booking.boardingPassRef,
      booking: enrichBooking(booking),
      qrPayload,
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
