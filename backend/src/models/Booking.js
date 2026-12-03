import mongoose from 'mongoose';

const passengerDetailSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    age: { type: Number, required: true, min: 1, max: 120 },
    gender: { type: String, enum: ['Male', 'Female', 'Other'], required: true },
    seatNo: { type: String, required: true, uppercase: true },
  },
  { _id: false }
);

const selectedSeatSnapshotSchema = new mongoose.Schema(
  {
    seatId: { type: mongoose.Schema.Types.ObjectId, ref: 'Seat', required: true },
    seatNo: { type: String, required: true, uppercase: true },
    class: { type: String, enum: ['economy', 'business'], required: true },
    price: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const bookingSchema = new mongoose.Schema(
  {
    pnr: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    flightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flight',
      required: true,
      index: true,
    },
    travelClass: {
      type: String,
      enum: ['economy', 'business'],
      required: true,
    },
    contactInfo: {
      email: { type: String, required: true, trim: true, lowercase: true },
      phone: { type: String, required: true, trim: true },
    },
    passengerDetails: {
      type: [passengerDetailSchema],
      required: true,
      validate: [(arr) => arr.length > 0, 'At least one passenger is required'],
    },
    selectedSeats: {
      type: [selectedSeatSnapshotSchema],
      required: true,
    },
    fareBreakdown: {
      baseFare: { type: Number, required: true },
      seatCharges: { type: Number, required: true },
      taxes: { type: Number, required: true },
      totalFare: { type: Number, required: true },
    },
    totalFare: {
      type: Number,
      required: true,
      min: 0,
    },
    paymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
    },
    holdExpiresAt: {
      type: Date,
      default: null,
    },
    bookingStatus: {
      type: String,
      enum: ['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'PAYMENT_FAILED', 'EXPIRED'],
      default: 'PENDING_PAYMENT',
    },
    refundStatus: {
      type: String,
      enum: ['NONE', 'INITIATED', 'PROCESSED'],
      default: 'NONE',
    },
    refundAmount: {
      type: Number,
      default: 0,
    },
    cancellationReason: {
      type: String,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    checkInStatus: {
      type: String,
      enum: ['NOT_CHECKED_IN', 'CHECKED_IN'],
      default: 'NOT_CHECKED_IN',
    },
    checkedInAt: {
      type: Date,
      default: null,
    },
    boardingGate: {
      type: String,
      default: null,
    },
    boardingPassRef: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },
    qrVerificationToken: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    disruptionStatus: {
      type: String,
      enum: ['NONE', 'FLIGHT_CANCELLED', 'REBOOKED', 'DISRUPTION_REJECTED'],
      default: 'NONE',
    },
    rebookingHistory: {
      type: [
        new mongoose.Schema(
          {
            previousFlightId: { type: mongoose.Schema.Types.ObjectId, ref: 'Flight' },
            previousPnr: { type: String },
            previousAirline: { type: String },
            previousFlightNumber: { type: String },
            previousSource: { type: String },
            previousDestination: { type: String },
            previousDepartureTime: { type: Date },
            previousArrivalTime: { type: Date },
            previousSeats: { type: [String], default: [] },
            reason: { type: String },
            rebookedAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  }
);

export const Booking = mongoose.model('Booking', bookingSchema);
