import mongoose from 'mongoose';

const alternativeOptionSchema = new mongoose.Schema(
  {
    flightId: { type: mongoose.Schema.Types.ObjectId, ref: 'Flight', required: true },
    airline: { type: String, required: true },
    flightNumber: { type: String, required: true },
    source: { type: String, required: true },
    destination: { type: String, required: true },
    departureTime: { type: Date, required: true },
    arrivalTime: { type: Date, required: true },
    duration: { type: Number, required: true },
    stops: { type: Number, default: 0 },
    farePerPassenger: { type: Number, required: true },
    fareDifference: { type: Number, default: 0 },
  },
  { _id: false }
);

const rebookingOfferSchema = new mongoose.Schema(
  {
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    originalFlightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flight',
      required: true,
      index: true,
    },
    originalFlightSnapshot: {
      airline: { type: String, required: true },
      flightNumber: { type: String, required: true },
      source: { type: String, required: true },
      destination: { type: String, required: true },
      departureTime: { type: Date, required: true },
      arrivalTime: { type: Date, required: true },
    },
    cancellationReason: {
      type: String,
      default: 'Flight cancelled by airline administrator',
    },
    travelClass: {
      type: String,
      enum: ['economy', 'business'],
      required: true,
    },
    passengerCount: {
      type: Number,
      required: true,
      min: 1,
    },
    alternatives: {
      type: [alternativeOptionSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED'],
      default: 'PENDING',
      index: true,
    },
    acceptedFlightId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flight',
      default: null,
    },
    acceptedSeats: {
      type: [String],
      default: [],
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    respondedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  }
);

rebookingOfferSchema.index(
  { bookingId: 1, status: 1 },
  { name: 'bookingId_status_lookup' }
);
rebookingOfferSchema.index(
  { bookingId: 1 },
  {
    name: 'bookingId_pending_unique',
    unique: true,
    partialFilterExpression: { status: 'PENDING' },
  }
);

export const RebookingOffer = mongoose.model('RebookingOffer', rebookingOfferSchema);
