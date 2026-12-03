import mongoose from 'mongoose';
import { Booking } from '../models/Booking.js';
import { Flight } from '../models/Flight.js';
import { RebookingOffer } from '../models/RebookingOffer.js';
import { Seat } from '../models/Seat.js';
import { runWithTransaction } from '../utils/dbTransaction.js';
import { AppError } from '../utils/errors.js';
import { generateUniquePnr } from '../utils/pnr.js';

const OFFER_VALIDITY_HOURS = 48;
let indexesVerified = false;

async function ensureRebookingOfferIndexes() {
  if (indexesVerified) return;
  try {
    const existing = await RebookingOffer.collection.indexes();
    const legacyBookingIdx = existing.find(
      (idx) => idx.name === 'bookingId_1' && idx.unique && !idx.partialFilterExpression
    );
    if (legacyBookingIdx) {
      await RebookingOffer.collection.dropIndex('bookingId_1');
    }
    await RebookingOffer.createIndexes();
    indexesVerified = true;
  } catch (err) {
    // Do not crash if collection doesn't exist yet; create() will build schema indexes
    if (err?.codeName !== 'NamespaceNotFound') {
      throw err;
    }
    indexesVerified = true;
  }
}

function isSameLocalCalendarDay(dateA, dateB) {
  const a = new Date(dateA);
  const b = new Date(dateB);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Count available seats (AVAILABLE or expired HELD) for a flight & travel class.
 */
async function getAvailableSeatCountsMap(flightIds, travelClass, session = null) {
  if (!flightIds || flightIds.length === 0) return new Map();
  const now = new Date();
  const agg = Seat.aggregate([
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
  if (session) agg.session(session);
  const rows = await agg;
  return new Map(rows.map((r) => [r._id.toString(), r.availableSeats]));
}

/**
 * Discover up to 3 alternative upcoming flights matching source, destination, class & passenger count.
 * Prefers same travel date first, departing after original departure, sorted by earliest departure.
 */
export async function findAlternativeFlights({
  originalFlight,
  travelClass,
  passengerCount,
  session = null,
}) {
  const now = new Date();
  const minDeparture =
    new Date(originalFlight.departureTime) > now
      ? new Date(originalFlight.departureTime)
      : now;

  const query = Flight.find({
    _id: { $ne: originalFlight._id },
    source: originalFlight.source,
    destination: originalFlight.destination,
    status: { $nin: ['cancelled', 'completed'] },
    travelClasses: travelClass,
    departureTime: { $gt: minDeparture },
  }).sort({ departureTime: 1 });

  if (session) query.session(session);
  const candidates = await query.lean();

  if (candidates.length === 0) return [];

  const seatCounts = await getAvailableSeatCountsMap(
    candidates.map((c) => c._id),
    travelClass,
    session
  );

  const eligible = candidates.filter(
    (c) => (seatCounts.get(c._id.toString()) || 0) >= passengerCount
  );

  const sameDay = eligible.filter((c) =>
    isSameLocalCalendarDay(c.departureTime, originalFlight.departureTime)
  );
  const laterDays = eligible.filter(
    (c) => !isSameLocalCalendarDay(c.departureTime, originalFlight.departureTime)
  );

  const prioritized = [...sameDay, ...laterDays].slice(0, 3);
  const originalUnitFare = Number(originalFlight.fares?.[travelClass] || 0);

  return prioritized.map((alt) => {
    const altUnitFare = Number(alt.fares?.[travelClass] || 0);
    return {
      flightId: alt._id,
      airline: alt.airline,
      flightNumber: alt.flightNumber,
      source: alt.source,
      destination: alt.destination,
      departureTime: alt.departureTime,
      arrivalTime: alt.arrivalTime,
      duration: alt.duration,
      stops: alt.stops,
      farePerPassenger: altUnitFare,
      fareDifference: Math.round((altUnitFare - originalUnitFare) * passengerCount),
    };
  });
}

/**
 * Cancel a flight as Admin, expire unconfirmed holds, preserve CONFIRMED bookings,
 * and generate RebookingOffers for every affected confirmed booking.
 */
export async function cancelFlightAndCreateOffers({
  flightId,
  reason = 'Flight cancelled by airline administrator',
}) {
  await ensureRebookingOfferIndexes();

  let previousFlightStatus = null;
  const expiredPendingIds = [];
  const releasedSeatIds = [];
  const createdOfferIds = [];
  const updatedConfirmedSnapshots = [];

  const compensate = async () => {
    if (createdOfferIds.length > 0) {
      await RebookingOffer.deleteMany({ _id: { $in: createdOfferIds } });
    }
    for (const snap of updatedConfirmedSnapshots) {
      await Booking.updateOne(
        { _id: snap.bookingId },
        {
          $set: {
            disruptionStatus: snap.disruptionStatus,
            cancellationReason: snap.cancellationReason,
          },
        }
      );
    }
    if (expiredPendingIds.length > 0) {
      await Booking.updateMany(
        { _id: { $in: expiredPendingIds }, bookingStatus: 'EXPIRED' },
        { $set: { bookingStatus: 'PENDING_PAYMENT' } }
      );
    }
    if (previousFlightStatus) {
      await Flight.updateOne({ _id: flightId }, { $set: { status: previousFlightStatus } });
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
      throw new AppError('Flight is already cancelled', 400, 'ALREADY_CANCELLED');
    }

    previousFlightStatus = flight.status;
    flight.status = 'cancelled';
    await flight.save(session ? { session } : {});

    // Expire unconfirmed pending/failed holds on the cancelled flight (do NOT offer rebooking to unpaid holds)
    const pendingQuery = Booking.find({
      flightId: flight._id,
      bookingStatus: { $in: ['PENDING_PAYMENT', 'PAYMENT_FAILED'] },
    });
    if (session) pendingQuery.session(session);
    const pendingBookings = await pendingQuery;

    if (pendingBookings.length > 0) {
      const pendingIds = pendingBookings.map((b) => b._id);
      expiredPendingIds.push(...pendingIds);
      const heldSeats = await Seat.find({ flightId: flight._id, status: 'HELD' })
        .select('_id')
        .lean();
      releasedSeatIds.push(...heldSeats.map((s) => s._id));
      await Booking.updateMany(
        { _id: { $in: pendingIds } },
        { $set: { bookingStatus: 'EXPIRED', holdExpiresAt: null } },
        session ? { session } : {}
      );
      await Seat.updateMany(
        { flightId: flight._id, status: 'HELD' },
        { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } },
        session ? { session } : {}
      );
    }

    // Identify all affected CONFIRMED bookings (do NOT silently cancel or transfer them)
    const confirmedQuery = Booking.find({
      flightId: flight._id,
      bookingStatus: 'CONFIRMED',
    });
    if (session) confirmedQuery.session(session);
    const affectedConfirmed = await confirmedQuery;

    const offers = [];
    const expiresAt = new Date(Date.now() + OFFER_VALIDITY_HOURS * 60 * 60 * 1000);

    for (const booking of affectedConfirmed) {
      const passengerCount = booking.selectedSeats?.length || booking.passengerDetails?.length || 1;
      const alternatives = await findAlternativeFlights({
        originalFlight: flight,
        travelClass: booking.travelClass,
        passengerCount,
        session,
      });

      const existingPendingQuery = RebookingOffer.findOne({
        bookingId: booking._id,
        status: 'PENDING',
      });
      if (session) existingPendingQuery.session(session);
      const existingPending = await existingPendingQuery;

      let offer = existingPending;
      if (!offer) {
        const [created] = await RebookingOffer.create(
          [
            {
              bookingId: booking._id,
              userId: booking.userId,
              originalFlightId: flight._id,
              originalFlightSnapshot: {
                airline: flight.airline,
                flightNumber: flight.flightNumber,
                source: flight.source,
                destination: flight.destination,
                departureTime: flight.departureTime,
                arrivalTime: flight.arrivalTime,
              },
              cancellationReason: reason,
              travelClass: booking.travelClass,
              passengerCount,
              alternatives,
              status: 'PENDING',
              expiresAt,
            },
          ],
          session ? { session } : {}
        );
        offer = created;
        createdOfferIds.push(offer._id);
      }

      updatedConfirmedSnapshots.push({
        bookingId: booking._id,
        disruptionStatus: booking.disruptionStatus,
        cancellationReason: booking.cancellationReason,
      });
      booking.disruptionStatus = 'FLIGHT_CANCELLED';
      booking.cancellationReason = reason;
      await booking.save(session ? { session } : {});

      offers.push(offer);
    }

    return {
      flight,
      affectedConfirmedBookings: affectedConfirmed.length,
      offersCreated: offers.length,
      offers,
    };
  }, compensate);
}

/**
 * Sync expired offers and annotate each alternative option with live availability.
 */
async function syncAndEnrichOffers(offers) {
  const now = new Date();
  const expiredIds = [];

  for (const offer of offers) {
    if (offer.status === 'PENDING' && new Date(offer.expiresAt) <= now) {
      offer.status = 'EXPIRED';
      expiredIds.push(offer._id);
    }
  }

  if (expiredIds.length > 0) {
    await RebookingOffer.updateMany(
      { _id: { $in: expiredIds }, status: 'PENDING' },
      { $set: { status: 'EXPIRED' } }
    );
  }

  // Collect all alternative flightIds across PENDING offers to check live availability
  const pendingAltFlightIds = [];
  for (const offer of offers) {
    if (offer.status === 'PENDING') {
      for (const alt of offer.alternatives || []) {
        pendingAltFlightIds.push(alt.flightId);
      }
    }
  }

  let flightStatusMap = new Map();
  let seatCountsByFlightAndClass = new Map();

  if (pendingAltFlightIds.length > 0) {
    const [flights, seatAgg] = await Promise.all([
      Flight.find({ _id: { $in: pendingAltFlightIds } })
        .select('status departureTime')
        .lean(),
      Seat.aggregate([
        {
          $match: {
            flightId: { $in: pendingAltFlightIds },
            $or: [{ status: 'AVAILABLE' }, { status: 'HELD', holdExpiresAt: { $lte: now } }],
          },
        },
        {
          $group: {
            _id: { flightId: '$flightId', class: '$class' },
            availableSeats: { $sum: 1 },
          },
        },
      ]),
    ]);

    flightStatusMap = new Map(flights.map((f) => [f._id.toString(), f]));
    seatCountsByFlightAndClass = new Map(
      seatAgg.map((s) => [`${s._id.flightId.toString()}:${s._id.class}`, s.availableSeats])
    );
  }

  return offers.map((offer) => {
    const obj = offer.toObject ? offer.toObject() : { ...offer };
    obj.alternatives = (obj.alternatives || []).map((alt) => {
      if (obj.status !== 'PENDING') return alt;
      const liveFlight = flightStatusMap.get(alt.flightId.toString());
      const availableSeats =
        seatCountsByFlightAndClass.get(`${alt.flightId.toString()}:${obj.travelClass}`) || 0;
      const isAvailable =
        Boolean(liveFlight) &&
        liveFlight.status !== 'cancelled' &&
        new Date(liveFlight.departureTime) > now &&
        availableSeats >= obj.passengerCount;

      return {
        ...alt,
        availableSeats,
        isAvailable,
      };
    });
    return obj;
  });
}

export async function getPassengerRebookingOffers(userId) {
  const offers = await RebookingOffer.find({ userId })
    .populate('bookingId', 'pnr totalFare bookingStatus disruptionStatus selectedSeats travelClass')
    .populate('acceptedFlightId', 'airline flightNumber source destination departureTime arrivalTime')
    .sort({ createdAt: -1 });

  return syncAndEnrichOffers(offers);
}

export async function getAdminDisruptionOverview() {
  const offers = await RebookingOffer.find()
    .populate('userId', 'name email')
    .populate('bookingId', 'pnr totalFare bookingStatus disruptionStatus selectedSeats')
    .populate('acceptedFlightId', 'airline flightNumber source destination departureTime')
    .sort({ createdAt: -1 })
    .limit(200);

  const enriched = await syncAndEnrichOffers(offers);

  const summary = {
    total: enriched.length,
    pending: 0,
    accepted: 0,
    rejected: 0,
    expired: 0,
  };

  for (const o of enriched) {
    if (o.status === 'PENDING') summary.pending += 1;
    else if (o.status === 'ACCEPTED') summary.accepted += 1;
    else if (o.status === 'REJECTED') summary.rejected += 1;
    else if (o.status === 'EXPIRED') summary.expired += 1;
  }

  return { summary, offers: enriched };
}

/**
 * Atomically accept a rebooking offer onto a chosen alternative flight.
 * Revalidates alternative flight & seats, reserves seats atomically, updates booking & PNR,
 * preserves original flight history, releases old seats, and prevents double-booking/duplicate accepts.
 */
export async function acceptRebookingOffer({ offerId, selectedFlightId, userId }) {
  if (!mongoose.isValidObjectId(offerId) || !mongoose.isValidObjectId(selectedFlightId)) {
    throw new AppError(
      'Valid offerId and selectedFlightId are required to accept a rebooking offer',
      400,
      'VALIDATION_ERROR'
    );
  }

  const now = new Date();

  // Pre-flight ownership & expiry check before transaction
  const preOffer = await RebookingOffer.findById(offerId);
  if (!preOffer) {
    throw new AppError('Rebooking offer not found', 404, 'OFFER_NOT_FOUND');
  }
  if (preOffer.userId.toString() !== userId) {
    throw new AppError('You do not have permission to accept this offer', 403, 'FORBIDDEN');
  }
  if (preOffer.status === 'PENDING' && new Date(preOffer.expiresAt) <= now) {
    preOffer.status = 'EXPIRED';
    await preOffer.save();
    throw new AppError(
      'This rebooking offer has expired. Please cancel the booking for a full refund.',
      400,
      'OFFER_EXPIRED'
    );
  }
  if (preOffer.status !== 'PENDING') {
    throw new AppError(
      `Rebooking offer cannot be accepted (current status: ${preOffer.status})`,
      409,
      'OFFER_ALREADY_PROCESSED'
    );
  }

  const reservedNewSeatIds = [];
  let offerClaimed = false;
  let bookingUpdated = false;
  let previousBookingSnapshot = null;

  const compensate = async () => {
    if (reservedNewSeatIds.length > 0 && !bookingUpdated) {
      await Seat.updateMany(
        { _id: { $in: reservedNewSeatIds }, bookingId: preOffer.bookingId },
        { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } }
      );
    }
    if (offerClaimed && !bookingUpdated) {
      await RebookingOffer.updateOne(
        { _id: offerId, status: 'ACCEPTED' },
        { $set: { status: 'PENDING', respondedAt: null, acceptedFlightId: null, acceptedSeats: [] } }
      );
    }
    if (previousBookingSnapshot && bookingUpdated) {
      // No-op if booking update already completed; only used if failure happens mid-way
    }
  };

  const result = await runWithTransaction(async (session) => {
    // 1. Atomically claim the PENDING offer so concurrent duplicate acceptances fail with 409
    const claimedOffer = await RebookingOffer.findOneAndUpdate(
      {
        _id: offerId,
        userId,
        status: 'PENDING',
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: 'ACCEPTED',
          respondedAt: now,
        },
      },
      { new: true, ...(session ? { session } : {}) }
    );

    if (!claimedOffer) {
      throw new AppError(
        'Rebooking offer has already been processed or expired',
        409,
        'OFFER_ALREADY_PROCESSED'
      );
    }
    offerClaimed = true;

    const offeredAlt = (claimedOffer.alternatives || []).find(
      (a) => a.flightId.toString() === String(selectedFlightId)
    );
    if (!offeredAlt) {
      throw new AppError(
        'Selected flight is not part of this rebooking offer',
        400,
        'INVALID_ALTERNATIVE_FLIGHT'
      );
    }

    // 2. Revalidate alternative flight
    const altFlightQuery = Flight.findById(selectedFlightId);
    if (session) altFlightQuery.session(session);
    const altFlight = await altFlightQuery;

    if (!altFlight || altFlight.status === 'cancelled' || new Date(altFlight.departureTime) <= now) {
      throw new AppError(
        'The selected alternative flight is no longer available',
        409,
        'ALTERNATIVE_UNAVAILABLE'
      );
    }

    // 3. Load the confirmed booking
    const bookingQuery = Booking.findById(claimedOffer.bookingId);
    if (session) bookingQuery.session(session);
    const booking = await bookingQuery;

    if (!booking || booking.bookingStatus !== 'CONFIRMED') {
      throw new AppError(
        'Original booking is no longer eligible for rebooking',
        400,
        'BOOKING_NOT_ELIGIBLE'
      );
    }

    const neededCount = booking.selectedSeats.length;
    if (!altFlight.travelClasses.includes(booking.travelClass)) {
      throw new AppError(
        `Travel class ${booking.travelClass} is unavailable on alternative flight`,
        409,
        'CLASS_UNAVAILABLE'
      );
    }

    // 4. Atomically reserve required number of seats on the alternative flight
    const candidatesQuery = Seat.find({
      flightId: altFlight._id,
      class: booking.travelClass,
      $or: [{ status: 'AVAILABLE' }, { status: 'HELD', holdExpiresAt: { $lte: now } }],
    }).sort({ row: 1, col: 1 });
    if (session) candidatesQuery.session(session);
    const candidateSeats = await candidatesQuery;

    const newBookedSeats = [];
    for (const candidate of candidateSeats) {
      if (newBookedSeats.length >= neededCount) break;
      const locked = await Seat.findOneAndUpdate(
        {
          _id: candidate._id,
          flightId: altFlight._id,
          class: booking.travelClass,
          $or: [{ status: 'AVAILABLE' }, { status: 'HELD', holdExpiresAt: { $lte: now } }],
        },
        {
          $set: {
            status: 'BOOKED',
            holdExpiresAt: null,
            heldBy: booking.userId,
            bookingId: booking._id,
          },
        },
        { new: true, ...(session ? { session } : {}) }
      );
      if (locked) {
        reservedNewSeatIds.push(locked._id);
        newBookedSeats.push(locked);
      }
    }

    if (newBookedSeats.length < neededCount) {
      throw new AppError(
        `Alternative flight ${altFlight.flightNumber} no longer has ${neededCount} available seat(s) in ${booking.travelClass} class.`,
        409,
        'INSUFFICIENT_SEATS'
      );
    }

    // 5. Preserve booking history & original flight details, update booking + generate updated PNR
    const origSnap = claimedOffer.originalFlightSnapshot;
    const oldSeatIds = booking.selectedSeats.map((s) => s.seatId);
    const oldSeatNos = booking.selectedSeats.map((s) => s.seatNo);
    previousBookingSnapshot = { pnr: booking.pnr };

    booking.rebookingHistory.push({
      previousFlightId: booking.flightId,
      previousPnr: booking.pnr,
      previousAirline: origSnap.airline,
      previousFlightNumber: origSnap.flightNumber,
      previousSource: origSnap.source,
      previousDestination: origSnap.destination,
      previousDepartureTime: origSnap.departureTime,
      previousArrivalTime: origSnap.arrivalTime,
      previousSeats: oldSeatNos,
      reason: claimedOffer.cancellationReason,
      rebookedAt: now,
    });

    booking.pnr = await generateUniquePnr(session);
    booking.flightId = altFlight._id;
    booking.selectedSeats = newBookedSeats.map((s) => ({
      seatId: s._id,
      seatNo: s.seatNo,
      class: s.class,
      price: s.price,
    }));
    booking.passengerDetails = booking.passengerDetails.map((p, idx) => ({
      fullName: p.fullName,
      age: p.age,
      gender: p.gender,
      seatNo: newBookedSeats[idx]?.seatNo || p.seatNo,
    }));
    booking.disruptionStatus = 'REBOOKED';
    booking.checkInStatus = 'NOT_CHECKED_IN';
    booking.checkedInAt = null;
    booking.boardingPassRef = undefined;
    booking.qrVerificationToken = undefined;
    booking.boardingGate = altFlight.gate;
    await booking.save(session ? { session } : {});
    bookingUpdated = true;

    claimedOffer.acceptedFlightId = altFlight._id;
    claimedOffer.acceptedSeats = newBookedSeats.map((s) => s.seatNo);
    await claimedOffer.save(session ? { session } : {});

    // 6. Release old seats on the original flight ONLY after booking rebooking & offer persistence succeed
    await Seat.updateMany(
      { _id: { $in: oldSeatIds }, bookingId: booking._id },
      { $set: { status: 'AVAILABLE', holdExpiresAt: null, heldBy: null, bookingId: null } },
      session ? { session } : {}
    );

    return { offer: claimedOffer, booking };
  }, compensate);

  const populatedBooking = await Booking.findById(result.booking._id)
    .populate('flightId')
    .populate('paymentId');

  return {
    offer: result.offer,
    booking: populatedBooking,
  };
}

/**
 * Reject a rebooking offer without silently altering or cancelling the booking.
 */
export async function rejectRebookingOffer({ offerId, userId }) {
  const offer = await RebookingOffer.findById(offerId);
  if (!offer) {
    throw new AppError('Rebooking offer not found', 404, 'OFFER_NOT_FOUND');
  }
  if (offer.userId.toString() !== userId) {
    throw new AppError('You do not have permission to reject this offer', 403, 'FORBIDDEN');
  }

  const now = new Date();
  if (offer.status === 'PENDING' && new Date(offer.expiresAt) <= now) {
    offer.status = 'EXPIRED';
    await offer.save();
    throw new AppError('Rebooking offer has already expired', 400, 'OFFER_EXPIRED');
  }
  if (offer.status !== 'PENDING') {
    throw new AppError(
      `Rebooking offer cannot be rejected (current status: ${offer.status})`,
      409,
      'OFFER_ALREADY_PROCESSED'
    );
  }

  offer.status = 'REJECTED';
  offer.respondedAt = now;
  await offer.save();

  await Booking.findByIdAndUpdate(offer.bookingId, {
    $set: { disruptionStatus: 'DISRUPTION_REJECTED' },
  });

  return {
    offer,
    nextAction:
      'Your booking remains unchanged. You may cancel this disrupted booking from My Trips to receive a full refund.',
  };
}
