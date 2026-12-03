import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Flight } from '../models/Flight.js';
import { Seat } from '../models/Seat.js';
import { Booking } from '../models/Booking.js';
import { Payment } from '../models/Payment.js';
import { RebookingOffer } from '../models/RebookingOffer.js';
import { calculateFareBreakdown } from '../utils/fareCalculator.js';
import { runWithTransaction } from '../utils/dbTransaction.js';
import { AppError } from '../utils/errors.js';

/**
 * Atomically hold requested seats and create a PENDING_PAYMENT booking.
 * Uses MongoDB multi-document transactions when on a replica set, or atomic single-document
 * findOneAndUpdate locks with explicit compensating rollback on standalone local MongoDB.
 */
export async function reserveSeatsAndCreateBooking({
  userId,
  flightId,
  travelClass,
  seatNumbers,
  passengerDetails,
  contactInfo,
}) {
  if (!mongoose.isValidObjectId(flightId)) {
    throw new AppError('Valid flightId is required', 400, 'VALIDATION_ERROR');
  }

  if (!Array.isArray(seatNumbers) || seatNumbers.length === 0) {
    throw new AppError('At least one seat must be selected', 400, 'VALIDATION_ERROR');
  }

  const normalizedSeats = [...new Set(seatNumbers.map((s) => String(s).trim().toUpperCase()))];
  if (normalizedSeats.length !== seatNumbers.length) {
    throw new AppError('Duplicate seat numbers in request', 400, 'VALIDATION_ERROR');
  }

  if (!Array.isArray(passengerDetails) || passengerDetails.length !== normalizedSeats.length) {
    throw new AppError(
      'Passenger details count must match selected seat count',
      400,
      'VALIDATION_ERROR'
    );
  }

  if (!contactInfo?.email || !contactInfo?.phone) {
    throw new AppError('Contact email and phone number are required', 400, 'VALIDATION_ERROR');
  }

  const bookingId = new mongoose.Types.ObjectId();
  const acquiredSeatIds = [];
  let bookingInserted = false;

  const compensate = async () => {
    if (acquiredSeatIds.length > 0) {
      await Seat.updateMany(
        {
          _id: { $in: acquiredSeatIds },
          bookingId,
          status: 'HELD',
        },
        {
          $set: {
            status: 'AVAILABLE',
            holdExpiresAt: null,
            heldBy: null,
            bookingId: null,
          },
        }
      );
    }
    if (bookingInserted) {
      await Booking.deleteOne({ _id: bookingId, bookingStatus: 'PENDING_PAYMENT' });
    }
  };

  return runWithTransaction(async (session) => {
    const flightQuery = Flight.findById(flightId);
    if (session) flightQuery.session(session);
    const flight = await flightQuery;

    if (!flight) {
      throw new AppError('Flight not found', 404, 'FLIGHT_NOT_FOUND');
    }
    if (flight.status === 'cancelled') {
      throw new AppError('Cannot book a cancelled flight', 400, 'FLIGHT_CANCELLED');
    }
    if (!flight.travelClasses.includes(travelClass)) {
      throw new AppError(
        `Travel class ${travelClass} is not available on this flight`,
        400,
        'INVALID_CLASS'
      );
    }

    const now = new Date();
    const holdExpiresAt = new Date(now.getTime() + env.seatHoldMinutes * 60 * 1000);

    const heldSeats = [];
    for (const seatNo of normalizedSeats) {
      const updatedSeat = await Seat.findOneAndUpdate(
        {
          flightId: flight._id,
          seatNo,
          class: travelClass,
          $or: [
            { status: 'AVAILABLE' },
            { status: 'HELD', holdExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'HELD',
            holdExpiresAt,
            heldBy: userId,
            bookingId,
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );

      if (!updatedSeat) {
        throw new AppError(
          `Seat ${seatNo} is no longer available or invalid for ${travelClass} class`,
          409,
          'SEAT_CONFLICT'
        );
      }

      acquiredSeatIds.push(updatedSeat._id);
      heldSeats.push(updatedSeat);
    }

    const fareBreakdown = calculateFareBreakdown({
      flight,
      seats: heldSeats,
      travelClass,
    });

    const formattedPassengers = passengerDetails.map((p, idx) => ({
      fullName: String(p.fullName || '').trim(),
      age: Number(p.age),
      gender: p.gender,
      seatNo: String(p.seatNo || normalizedSeats[idx]).trim().toUpperCase(),
    }));

    const [booking] = await Booking.create(
      [
        {
          _id: bookingId,
          userId,
          flightId: flight._id,
          travelClass,
          contactInfo: {
            email: String(contactInfo.email).trim().toLowerCase(),
            phone: String(contactInfo.phone).trim(),
          },
          passengerDetails: formattedPassengers,
          selectedSeats: heldSeats.map((s) => ({
            seatId: s._id,
            seatNo: s.seatNo,
            class: s.class,
            price: s.price,
          })),
          fareBreakdown,
          totalFare: fareBreakdown.totalFare,
          holdExpiresAt,
          bookingStatus: 'PENDING_PAYMENT',
          boardingGate: flight.gate,
        },
      ],
      session ? { session } : {}
    );
    bookingInserted = true;

    return booking;
  }, compensate);
}

/**
 * Release held seats for an unconfirmed booking (used on abandonment or failure).
 */
export async function releaseBookingHold(bookingId, userId, isAdmin = false) {
  return runWithTransaction(async (session) => {
    const query = Booking.findById(bookingId);
    if (session) query.session(session);
    const booking = await query;

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }
    if (!isAdmin && booking.userId.toString() !== userId) {
      throw new AppError('Access denied for this booking', 403, 'FORBIDDEN');
    }
    if (booking.bookingStatus === 'CONFIRMED') {
      throw new AppError('Cannot release a confirmed booking; cancel it instead', 400, 'INVALID_STATE');
    }

    const seatIds = booking.selectedSeats.map((s) => s.seatId);
    await Seat.updateMany(
      {
        _id: { $in: seatIds },
        bookingId: booking._id,
        status: 'HELD',
      },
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

    if (booking.bookingStatus === 'PENDING_PAYMENT') {
      booking.bookingStatus = 'EXPIRED';
    }
    booking.holdExpiresAt = null;
    await booking.save(session ? { session } : {});
    return booking;
  });
}

/**
 * Cancel a booking, release seats back to AVAILABLE, and update refund status.
 */
export async function cancelUserBooking({
  bookingId,
  userId,
  isAdmin = false,
  reason = 'Cancelled by passenger',
}) {
  return runWithTransaction(async (session) => {
    const query = Booking.findById(bookingId);
    if (session) query.session(session);
    const booking = await query;

    if (!booking) {
      throw new AppError('Booking not found', 404, 'BOOKING_NOT_FOUND');
    }

    if (!isAdmin && booking.userId.toString() !== userId) {
      throw new AppError('You can only cancel your own bookings', 403, 'FORBIDDEN');
    }

    if (booking.bookingStatus === 'CANCELLED') {
      throw new AppError('Booking is already cancelled', 400, 'ALREADY_CANCELLED');
    }

    const flightQuery = Flight.findById(booking.flightId);
    if (session) flightQuery.session(session);
    const flight = await flightQuery;

    if (
      flight &&
      flight.status !== 'cancelled' &&
      new Date(flight.departureTime) <= new Date() &&
      !isAdmin
    ) {
      throw new AppError(
        'Cannot cancel a booking after flight departure',
        400,
        'DEPARTURE_PASSED'
      );
    }

    const wasConfirmed = booking.bookingStatus === 'CONFIRMED';
    booking.bookingStatus = 'CANCELLED';
    booking.cancellationReason = reason;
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
      await RebookingOffer.updateMany(
        { bookingId: booking._id, status: 'PENDING' },
        { $set: { status: 'EXPIRED', respondedAt: new Date() } },
        session ? { session } : {}
      );
    }

    await booking.save(session ? { session } : {});

    const seatIds = booking.selectedSeats.map((s) => s.seatId);
    await Seat.updateMany(
      {
        _id: { $in: seatIds },
        bookingId: booking._id,
      },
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

    return booking;
  });
}
