import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { Booking } from '../models/Booking.js';
import { Flight } from '../models/Flight.js';
import { Payment } from '../models/Payment.js';
import { Seat } from '../models/Seat.js';
import { calculateFareBreakdown } from '../utils/fareCalculator.js';
import { generateUniquePnr } from '../utils/pnr.js';
import { runWithTransaction } from '../utils/dbTransaction.js';
import { AppError } from '../utils/errors.js';

/**
 * DEVELOPMENT-ONLY mock payment confirmation for local demos without Razorpay keys.
 * Strictly blocked outside NODE_ENV=development and completely isolated from Razorpay integration.
 */
export async function confirmBookingDevDemoOnly({ bookingId, userId }) {
  if (env.nodeEnv !== 'development') {
    throw new AppError(
      'Development-only demo payment is disabled outside development mode.',
      403,
      'DEV_DEMO_DISABLED'
    );
  }

  let bookedSeatIds = [];
  let bookingConfirmed = false;

  const compensate = async () => {
    if (bookedSeatIds.length > 0 && !bookingConfirmed) {
      const holdRestore = new Date(Date.now() + env.seatHoldMinutes * 60 * 1000);
      await Seat.updateMany(
        { _id: { $in: bookedSeatIds }, bookingId, status: 'BOOKED' },
        { $set: { status: 'HELD', holdExpiresAt: holdRestore } }
      );
    }
  };

  const confirmedBooking = await runWithTransaction(async (session) => {
    const bookingQuery = Booking.findById(bookingId);
    if (session) bookingQuery.session(session);
    const booking = await bookingQuery;

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }
    if (booking.userId.toString() !== userId) {
      throw new AppError('Access denied for this booking', 403, 'FORBIDDEN');
    }
    if (booking.bookingStatus === 'CONFIRMED') {
      return booking;
    }
    if (booking.bookingStatus === 'CANCELLED') {
      throw new AppError('Cannot pay for a cancelled booking', 400, 'BOOKING_CANCELLED');
    }

    const flightQuery = Flight.findById(booking.flightId);
    if (session) flightQuery.session(session);
    const flight = await flightQuery;
    if (!flight || flight.status === 'cancelled') {
      throw new AppError('Flight is unavailable or cancelled', 400, 'FLIGHT_UNAVAILABLE');
    }

    const seatIds = booking.selectedSeats.map((s) => s.seatId);
    const seatResult = await Seat.updateMany(
      {
        _id: { $in: seatIds },
        bookingId: booking._id,
        status: 'HELD',
      },
      {
        $set: {
          status: 'BOOKED',
          holdExpiresAt: null,
        },
      },
      session ? { session } : {}
    );

    if (seatResult.modifiedCount !== seatIds.length) {
      bookedSeatIds = seatIds;
      throw new AppError(
        'Seat hold expired before demo payment could complete. Please re-select seats.',
        409,
        'SEAT_HOLD_EXPIRED'
      );
    }
    bookedSeatIds = seatIds;

    const heldSeatsQuery = Seat.find({ _id: { $in: seatIds } });
    if (session) heldSeatsQuery.session(session);
    const seatDocs = await heldSeatsQuery;

    const fareBreakdown = calculateFareBreakdown({
      flight,
      seats: seatDocs,
      travelClass: booking.travelClass,
    });

    const pnr = booking.pnr || (await generateUniquePnr(session));
    const suffix = crypto.randomBytes(5).toString('hex');

    const [payment] = await Payment.create(
      [
        {
          bookingId: booking._id,
          userId: booking.userId,
          razorpayOrderId: `dev_demo_order_${suffix}`,
          razorpayPaymentId: `dev_demo_pay_${suffix}`,
          razorpaySignature: 'dev_demo_mock_signature',
          amount: fareBreakdown.totalFare,
          amountInPaise: Math.round(fareBreakdown.totalFare * 100),
          currency: 'INR',
          paymentStatus: 'PAID',
          verifiedAt: new Date(),
        },
      ],
      session ? { session } : {}
    );

    booking.pnr = pnr;
    booking.fareBreakdown = fareBreakdown;
    booking.totalFare = fareBreakdown.totalFare;
    booking.paymentId = payment._id;
    booking.bookingStatus = 'CONFIRMED';
    booking.holdExpiresAt = null;
    await booking.save(session ? { session } : {});
    bookingConfirmed = true;

    return booking;
  }, compensate);

  return Booking.findById(confirmedBooking._id).populate('flightId').populate('paymentId');
}
