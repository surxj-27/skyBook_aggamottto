import mongoose from 'mongoose';
import { connectDatabase } from '../config/db.js';
import { User } from '../models/User.js';
import { Flight } from '../models/Flight.js';
import { Seat } from '../models/Seat.js';
import { Booking } from '../models/Booking.js';
import { Payment } from '../models/Payment.js';
import { buildSeatsForFlight } from '../utils/seatGenerator.js';
import { getAirportByCode } from '../data/airports.js';

const ROUTE_TEMPLATES = [
  {
    source: 'DEL',
    destination: 'BOM',
    duration: 130,
    baseEconomy: 4899,
    baseBusiness: 13999,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 210, depHour: 6, depMin: 15, stops: 0, factor: 0.94, aircraft: 'Airbus A321neo' },
      { airline: 'Vistara', code: 'UK', numBase: 951, depHour: 9, depMin: 30, stops: 0, factor: 1.08, aircraft: 'Boeing 737 MAX' },
      { airline: 'Air India', code: 'AI', numBase: 865, depHour: 14, depMin: 10, stops: 0, factor: 1.02, aircraft: 'Airbus A320neo' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1120, depHour: 18, depMin: 45, stops: 0, factor: 0.89, aircraft: 'Boeing 737-8' },
      { airline: 'SpiceJet', code: 'SG', numBase: 8192, depHour: 21, depMin: 20, stops: 1, factor: 0.82, aircraft: 'Boeing 737-800', extraMins: 65 },
    ],
  },
  {
    source: 'BOM',
    destination: 'DEL',
    duration: 135,
    baseEconomy: 4999,
    baseBusiness: 14299,
    flights: [
      { airline: 'Vistara', code: 'UK', numBase: 940, depHour: 7, depMin: 0, stops: 0, factor: 1.06, aircraft: 'Airbus A320neo' },
      { airline: 'IndiGo', code: '6E', numBase: 5012, depHour: 11, depMin: 40, stops: 0, factor: 0.95, aircraft: 'Airbus A321neo' },
      { airline: 'Air India', code: 'AI', numBase: 678, depHour: 16, depMin: 25, stops: 0, factor: 1.0, aircraft: 'Airbus A320neo' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1345, depHour: 20, depMin: 15, stops: 0, factor: 0.91, aircraft: 'Boeing 737 MAX' },
    ],
  },
  {
    source: 'DEL',
    destination: 'BLR',
    duration: 165,
    baseEconomy: 5699,
    baseBusiness: 15999,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 2041, depHour: 6, depMin: 50, stops: 0, factor: 0.95, aircraft: 'Airbus A321neo' },
      { airline: 'Air India', code: 'AI', numBase: 504, depHour: 12, depMin: 15, stops: 0, factor: 1.04, aircraft: 'Airbus A320neo' },
      { airline: 'Vistara', code: 'UK', numBase: 817, depHour: 17, depMin: 40, stops: 0, factor: 1.1, aircraft: 'Boeing 737 MAX' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1412, depHour: 21, depMin: 5, stops: 0, factor: 0.88, aircraft: 'Boeing 737-8' },
    ],
  },
  {
    source: 'BLR',
    destination: 'DEL',
    duration: 170,
    baseEconomy: 5599,
    baseBusiness: 15799,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 6120, depHour: 8, depMin: 10, stops: 0, factor: 0.93, aircraft: 'Airbus A320neo' },
      { airline: 'Vistara', code: 'UK', numBase: 814, depHour: 15, depMin: 0, stops: 0, factor: 1.07, aircraft: 'Airbus A320neo' },
      { airline: 'Air India', code: 'AI', numBase: 804, depHour: 19, depMin: 30, stops: 0, factor: 1.01, aircraft: 'Airbus A321neo' },
    ],
  },
  {
    source: 'BOM',
    destination: 'GOI',
    duration: 75,
    baseEconomy: 3199,
    baseBusiness: 9499,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 5384, depHour: 7, depMin: 35, stops: 0, factor: 0.92, aircraft: 'Airbus A320neo' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1188, depHour: 13, depMin: 20, stops: 0, factor: 0.88, aircraft: 'Boeing 737-8' },
      { airline: 'Air India', code: 'AI', numBase: 663, depHour: 18, depMin: 10, stops: 0, factor: 1.05, aircraft: 'Airbus A320' },
    ],
  },
  {
    source: 'DEL',
    destination: 'HYD',
    duration: 135,
    baseEconomy: 4799,
    baseBusiness: 13499,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 2418, depHour: 7, depMin: 20, stops: 0, factor: 0.94, aircraft: 'Airbus A320neo' },
      { airline: 'Air India', code: 'AI', numBase: 542, depHour: 14, depMin: 50, stops: 0, factor: 1.03, aircraft: 'Airbus A320neo' },
      { airline: 'Vistara', code: 'UK', numBase: 879, depHour: 19, depMin: 15, stops: 0, factor: 1.08, aircraft: 'Airbus A320neo' },
    ],
  },
  {
    source: 'BLR',
    destination: 'CCU',
    duration: 155,
    baseEconomy: 5199,
    baseBusiness: 14499,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 479, depHour: 6, depMin: 40, stops: 0, factor: 0.95, aircraft: 'Airbus A320neo' },
      { airline: 'Air India', code: 'AI', numBase: 772, depHour: 16, depMin: 10, stops: 0, factor: 1.04, aircraft: 'Airbus A320neo' },
    ],
  },
  {
    source: 'MAA',
    destination: 'DEL',
    duration: 170,
    baseEconomy: 5499,
    baseBusiness: 15299,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 2762, depHour: 8, depMin: 25, stops: 0, factor: 0.96, aircraft: 'Airbus A321neo' },
      { airline: 'Air India', code: 'AI', numBase: 539, depHour: 15, depMin: 45, stops: 0, factor: 1.03, aircraft: 'Airbus A320neo' },
    ],
  },
  {
    source: 'DEL',
    destination: 'MAA',
    duration: 165,
    baseEconomy: 5499,
    baseBusiness: 15399,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 2765, depHour: 7, depMin: 15, stops: 0, factor: 0.95, aircraft: 'Airbus A321neo' },
      { airline: 'Air India', code: 'AI', numBase: 540, depHour: 16, depMin: 20, stops: 0, factor: 1.04, aircraft: 'Airbus A320neo' },
    ],
  },
  {
    source: 'BOM',
    destination: 'BLR',
    duration: 105,
    baseEconomy: 4199,
    baseBusiness: 11999,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 5112, depHour: 8, depMin: 0, stops: 0, factor: 0.94, aircraft: 'Airbus A320neo' },
      { airline: 'Vistara', code: 'UK', numBase: 851, depHour: 13, depMin: 45, stops: 0, factor: 1.06, aircraft: 'Airbus A320neo' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1301, depHour: 19, depMin: 20, stops: 0, factor: 0.89, aircraft: 'Boeing 737-8' },
    ],
  },
  {
    source: 'BLR',
    destination: 'BOM',
    duration: 110,
    baseEconomy: 4299,
    baseBusiness: 12199,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 5115, depHour: 9, depMin: 15, stops: 0, factor: 0.95, aircraft: 'Airbus A320neo' },
      { airline: 'Air India', code: 'AI', numBase: 610, depHour: 17, depMin: 30, stops: 0, factor: 1.02, aircraft: 'Airbus A320neo' },
    ],
  },
  {
    source: 'GOI',
    destination: 'BOM',
    duration: 75,
    baseEconomy: 3299,
    baseBusiness: 9699,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 5385, depHour: 10, depMin: 15, stops: 0, factor: 0.93, aircraft: 'Airbus A320neo' },
      { airline: 'Akasa Air', code: 'QP', numBase: 1189, depHour: 16, depMin: 40, stops: 0, factor: 0.89, aircraft: 'Boeing 737-8' },
    ],
  },
  {
    source: 'HYD',
    destination: 'DEL',
    duration: 140,
    baseEconomy: 4899,
    baseBusiness: 13699,
    flights: [
      { airline: 'IndiGo', code: '6E', numBase: 2419, depHour: 9, depMin: 45, stops: 0, factor: 0.95, aircraft: 'Airbus A320neo' },
      { airline: 'Vistara', code: 'UK', numBase: 880, depHour: 18, depMin: 30, stops: 0, factor: 1.07, aircraft: 'Airbus A320neo' },
    ],
  },
];

// Deterministic day-of-cycle price multipliers so Fare Calendar displays Low / Typical / High variations
const DAY_MULTIPLIERS = [1.14, 1.05, 0.86, 0.91, 1.0, 1.18, 1.24, 0.84, 0.93, 1.02, 1.08, 0.88, 1.15, 0.97, 1.04];

export async function seedDatabase({ reset = false } = {}) {
  if (reset) {
    await Promise.all([
      Payment.deleteMany({}),
      Booking.deleteMany({}),
      Seat.deleteMany({}),
      Flight.deleteMany({}),
      User.deleteMany({}),
    ]);
  }

  let adminUser = await User.findOne({ email: 'admin@skybook.in' });
  if (!adminUser) {
    adminUser = await User.create({
      name: 'SkyBook Operations Admin',
      email: 'admin@skybook.in',
      password: 'Admin@123',
      role: 'admin',
    });
  }

  let passengerUser = await User.findOne({ email: 'passenger@skybook.in' });
  if (!passengerUser) {
    passengerUser = await User.create({
      name: 'Aarav Sharma',
      email: 'passenger@skybook.in',
      password: 'Passenger@123',
      role: 'passenger',
    });
  }

  // Use local midnight so dayOffset=0 always corresponds to local today
  const startDate = new Date();
  startDate.setHours(0, 0, 0, 0);

  let createdFlights = 0;
  let skippedFlights = 0;
  let createdSeats = 0;

  for (let dayOffset = 0; dayOffset < 15; dayOffset += 1) {
    const dayMultiplier = DAY_MULTIPLIERS[dayOffset % DAY_MULTIPLIERS.length];

    for (const route of ROUTE_TEMPLATES) {
      const originMeta = getAirportByCode(route.source);

      for (const tpl of route.flights) {
        const depDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + dayOffset);
        depDate.setHours(tpl.depHour, tpl.depMin, 0, 0);

        if (depDate.getTime() <= Date.now() + 30 * 60 * 1000) {
          continue;
        }

        const totalDuration = route.duration + (tpl.extraMins || 0);
        const arrDate = new Date(depDate.getTime() + totalDuration * 60 * 1000);
        const flightNumber = `${tpl.code}-${tpl.numBase + dayOffset}`;

        // Idempotent check per (flightNumber, departureTime) so repeated runs never duplicate flights
        let flight = await Flight.findOne({ flightNumber, departureTime: depDate });
        if (flight) {
          skippedFlights += 1;
        } else {
          const economyFare = Math.round((route.baseEconomy * tpl.factor * dayMultiplier) / 10) * 10;
          const businessFare = Math.round((route.baseBusiness * tpl.factor * dayMultiplier) / 10) * 10;

          flight = await Flight.create({
            airline: tpl.airline,
            flightNumber,
            source: route.source,
            destination: route.destination,
            departureTime: depDate,
            arrivalTime: arrDate,
            duration: totalDuration,
            stops: tpl.stops,
            fares: {
              economy: economyFare,
              business: businessFare,
            },
            travelClasses: ['economy', 'business'],
            status: 'scheduled',
            gate: `${String.fromCharCode(65 + ((dayOffset + tpl.numBase) % 4))}${1 + ((tpl.numBase + dayOffset) % 18)}`,
            terminal: originMeta?.terminal || 'T1',
            aircraft: tpl.aircraft,
          });
          createdFlights += 1;
        }

        // Ensure seats exist for this flight without overwriting any existing seat reservations
        const existingSeatCount = await Seat.countDocuments({ flightId: flight._id });
        if (existingSeatCount === 0) {
          const seats = buildSeatsForFlight(flight._id);
          const preBookedSet = dayOffset <= 2 ? new Set(['1A', '5A', '5B', '7F', '9C']) : new Set(['6A', '8D']);
          for (const seat of seats) {
            if (preBookedSet.has(seat.seatNo)) {
              seat.status = 'BOOKED';
            }
          }
          await Seat.insertMany(seats);
          createdSeats += seats.length;
        }
      }
    }
  }

  const [totalFlightsInDb, totalSeatsInDb] = await Promise.all([
    Flight.countDocuments(),
    Seat.countDocuments(),
  ]);

  return {
    createdFlights,
    skippedFlights,
    createdSeats,
    totalFlightsInDb,
    totalSeatsInDb,
    adminEmail: adminUser.email,
    passengerEmail: passengerUser.email,
  };
}

// Run when executed directly via `npm run seed`
const isDirectRun = process.argv[1] && process.argv[1].endsWith('seed.js');
if (isDirectRun) {
  const shouldReset = process.argv.includes('--reset');
  connectDatabase()
    .then(() => seedDatabase({ reset: shouldReset }))
    .then((result) => {
      console.log('SkyBook seed completed:', result);
      return mongoose.disconnect();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
