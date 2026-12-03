import mongoose from 'mongoose';

const flightSchema = new mongoose.Schema(
  {
    airline: {
      type: String,
      required: true,
      trim: true,
    },
    flightNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    source: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 3,
      maxlength: 3,
    },
    destination: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 3,
      maxlength: 3,
    },
    departureTime: {
      type: Date,
      required: true,
    },
    arrivalTime: {
      type: Date,
      required: true,
    },
    duration: {
      type: Number, // in minutes
      required: true,
      min: 15,
    },
    stops: {
      type: Number,
      default: 0,
      min: 0,
    },
    fares: {
      economy: {
        type: Number,
        required: true,
        min: 500,
      },
      business: {
        type: Number,
        required: true,
        min: 1000,
      },
    },
    travelClasses: {
      type: [String],
      enum: ['economy', 'business'],
      default: ['economy', 'business'],
    },
    status: {
      type: String,
      enum: ['scheduled', 'delayed', 'cancelled', 'completed'],
      default: 'scheduled',
    },
    gate: {
      type: String,
      default: 'A12',
    },
    terminal: {
      type: String,
      default: 'T3',
    },
    aircraft: {
      type: String,
      default: 'Airbus A320neo',
    },
  },
  {
    timestamps: true,
  }
);

flightSchema.index({ source: 1, destination: 1, departureTime: 1, status: 1 });
flightSchema.index({ flightNumber: 1, departureTime: 1 }, { unique: true });

export const Flight = mongoose.model('Flight', flightSchema);
