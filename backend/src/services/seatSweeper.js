import { Seat } from '../models/Seat.js';
import { Booking } from '../models/Booking.js';

/**
 * Release all seats whose 10-minute payment hold has expired and mark stale bookings EXPIRED.
 */
export async function releaseExpiredSeatHolds() {
  const now = new Date();
  const expiredSeats = await Seat.find({
    status: 'HELD',
    holdExpiresAt: { $lte: now },
  })
    .select('_id bookingId')
    .lean();

  if (expiredSeats.length === 0) {
    return { releasedSeats: 0, expiredBookings: 0 };
  }

  const seatIds = expiredSeats.map((s) => s._id);
  const bookingIds = [
    ...new Set(expiredSeats.map((s) => s.bookingId).filter(Boolean).map((id) => id.toString())),
  ];

  const seatUpdate = await Seat.updateMany(
    {
      _id: { $in: seatIds },
      status: 'HELD',
      holdExpiresAt: { $lte: now },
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

  let expiredBookings = 0;
  if (bookingIds.length > 0) {
    const bookingUpdate = await Booking.updateMany(
      {
        _id: { $in: bookingIds },
        bookingStatus: 'PENDING_PAYMENT',
        holdExpiresAt: { $lte: now },
      },
      {
        $set: {
          bookingStatus: 'EXPIRED',
          holdExpiresAt: null,
        },
      }
    );
    expiredBookings = bookingUpdate.modifiedCount || 0;
  }

  return {
    releasedSeats: seatUpdate.modifiedCount || 0,
    expiredBookings,
  };
}

let sweeperHandle = null;

/**
 * FR-13: Start background sweeper job running every 1 minute to release expired seat holds.
 */
export function startSeatHoldSweeper(intervalMs = 60 * 1000) {
  if (sweeperHandle) return sweeperHandle;

  sweeperHandle = setInterval(async () => {
    try {
      const result = await releaseExpiredSeatHolds();
      if (result.releasedSeats > 0) {
        console.log(
          `[SeatSweeper] Released ${result.releasedSeats} expired seat holds (${result.expiredBookings} bookings expired).`
        );
      }
    } catch (err) {
      console.error('[SeatSweeper] Error sweeping expired holds:', err.message);
    }
  }, intervalMs);

  // Do not prevent graceful process exit
  if (typeof sweeperHandle.unref === 'function') {
    sweeperHandle.unref();
  }

  return sweeperHandle;
}

export function stopSeatHoldSweeper() {
  if (sweeperHandle) {
    clearInterval(sweeperHandle);
    sweeperHandle = null;
  }
}
