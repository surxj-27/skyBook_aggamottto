import mongoose from 'mongoose';

const seatSchema = new mongoose.Schema(
  {
    flightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flight',
      required: true,
    },
    seatNo: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    row: {
      type: Number,
      required: true,
    },
    col: {
      type: String,
      required: true,
    },
    seatType: {
      type: String,
      enum: ['window', 'middle', 'aisle'],
      required: true,
    },
    class: {
      type: String,
      enum: ['economy', 'business'],
      required: true,
    },
    price: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ['AVAILABLE', 'HELD', 'BOOKED'],
      default: 'AVAILABLE',
    },
    holdExpiresAt: {
      type: Date,
      default: null,
    },
    heldBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// FR-06: Critical unique compound index preventing duplicate seat records per flight
seatSchema.index({ flightId: 1, seatNo: 1 }, { unique: true });
seatSchema.index({ status: 1, holdExpiresAt: 1 });

export const Seat = mongoose.model('Seat', seatSchema);
