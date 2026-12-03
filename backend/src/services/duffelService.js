import { env } from '../config/env.js';
import { getAirportByCode } from '../data/airports.js';
import { AppError } from '../utils/errors.js';

const DUFFEL_OFFER_REQUESTS_URL =
  'https://api.duffel.com/air/offer_requests?return_offers=true&supplier_timeout=10000';

export function isDuffelConfigured(token = env.duffelAccessToken) {
  return Boolean(token && !String(token).includes('your_token'));
}

/**
 * Parse an ISO-8601 duration string (e.g. "PT2H5M", "P1DT1H30M") into total minutes.
 */
export function parseIsoDurationToMinutes(isoDuration, fallbackDep = null, fallbackArr = null) {
  if (typeof isoDuration === 'string') {
    const match = isoDuration.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (match) {
      const days = Number(match[1] || 0);
      const hours = Number(match[2] || 0);
      const mins = Number(match[3] || 0);
      const total = days * 24 * 60 + hours * 60 + mins;
      if (total > 0) return total;
    }
  }
  if (fallbackDep && fallbackArr) {
    const diff = Math.round(
      (new Date(fallbackArr).getTime() - new Date(fallbackDep).getTime()) / (60 * 1000)
    );
    if (Number.isFinite(diff) && diff > 0) return diff;
  }
  return 0;
}

function getTimeWindow(dateValue) {
  const hour = new Date(dateValue).getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  return 'night';
}

/**
 * Map an official Duffel v2 Offer object into SkyBook's search card shape.
 * Explicitly marks dataSource='duffel_test' and isBookableInMongoDb=false.
 */
export function mapDuffelOfferToSearchResult(offer, { travelClass = 'economy', passengers = 1 } = {}) {
  const firstSlice = offer?.slices?.[0];
  const segments = firstSlice?.segments || [];
  const firstSeg = segments[0] || {};
  const lastSeg = segments[segments.length - 1] || firstSeg;

  const carrierIata =
    firstSeg?.marketing_carrier?.iata_code || offer?.owner?.iata_code || '';
  const carrierName =
    firstSeg?.marketing_carrier?.name || offer?.owner?.name || 'Airline';
  const rawFlightNo = firstSeg?.marketing_carrier_flight_number || '';
  const primaryFlightNumber =
    carrierIata && rawFlightNo
      ? `${carrierIata}-${rawFlightNo}`
      : rawFlightNo || offer.id.slice(-8).toUpperCase();

  const departureTime = firstSeg?.departing_at || null;
  const arrivalTime = lastSeg?.arriving_at || null;
  const duration = parseIsoDurationToMinutes(firstSlice?.duration, departureTime, arrivalTime);
  const stops = Math.max(0, segments.length - 1);

  const totalAmount = Number(offer?.total_amount || 0);
  const paxCount = Math.max(1, Number(passengers) || 1);
  const farePerPassenger = Math.round((totalAmount / paxCount) * 100) / 100;
  const currency = offer?.total_currency || 'USD';

  const source = (firstSlice?.origin?.iata_code || '').toUpperCase();
  const destination = (firstSlice?.destination?.iata_code || '').toUpperCase();

  return {
    _id: offer.id,
    duffelOfferId: offer.id,
    dataSource: 'duffel_test',
    isBookableInMongoDb: false,
    liveMode: Boolean(offer.live_mode),
    airline: carrierName,
    airlineIata: carrierIata,
    airlineLogoUrl: offer?.owner?.logo_symbol_url || null,
    flightNumber: segments.length > 1 ? `${primaryFlightNumber} (+${segments.length - 1})` : primaryFlightNumber,
    source,
    destination,
    departureTime,
    arrivalTime,
    duration,
    stops,
    travelClass,
    fare: farePerPassenger,
    totalAmount,
    currency,
    availableSeats: null, // External Duffel offer; not backed by local MongoDB Seat collection
    expiresAt: offer.expires_at || null,
    sourceAirport: getAirportByCode(source) || {
      code: source,
      city: firstSlice?.origin?.city_name || source,
      name: firstSlice?.origin?.name || source,
    },
    destinationAirport: getAirportByCode(destination) || {
      code: destination,
      city: firstSlice?.destination?.city_name || destination,
      name: firstSlice?.destination?.name || destination,
    },
    departureWindow: departureTime ? getTimeWindow(departureTime) : 'morning',
    arrivalWindow: arrivalTime ? getTimeWindow(arrivalTime) : 'morning',
    segments: segments.map((seg) => ({
      flightNumber: `${seg.marketing_carrier?.iata_code || ''}-${seg.marketing_carrier_flight_number || ''}`,
      origin: seg.origin?.iata_code,
      destination: seg.destination?.iata_code,
      departingAt: seg.departing_at,
      arrivingAt: seg.arriving_at,
      aircraft: seg.aircraft?.name || null,
    })),
  };
}

/**
 * Query the official Duffel v2 Offer Requests API in Test Mode.
 */
export async function searchDuffelOffers({
  source,
  destination,
  date,
  passengers = 1,
  travelClass = 'economy',
  token = env.duffelAccessToken,
  fetchFn = fetch,
}) {
  if (!isDuffelConfigured(token)) {
    throw new AppError(
      'DUFFEL_ACCESS_TOKEN is not configured on the server.',
      503,
      'DUFFEL_NOT_CONFIGURED'
    );
  }

  const paxCount = Math.min(Math.max(Number(passengers) || 1, 1), 9);
  const cabinClass = ['economy', 'premium_economy', 'business', 'first'].includes(travelClass)
    ? travelClass
    : 'economy';

  const requestBody = {
    data: {
      slices: [
        {
          origin: String(source).trim().toUpperCase(),
          destination: String(destination).trim().toUpperCase(),
          departure_date: String(date).trim(),
        },
      ],
      passengers: Array.from({ length: paxCount }, () => ({ type: 'adult' })),
      cabin_class: cabinClass,
    },
  };

  let response;
  try {
    response = await fetchFn(DUFFEL_OFFER_REQUESTS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Duffel-Version': 'v2',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new AppError(
      `Unable to reach Duffel API: ${err.message}`,
      502,
      'DUFFEL_NETWORK_ERROR'
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new AppError('Invalid JSON response received from Duffel API', 502, 'DUFFEL_BAD_RESPONSE');
  }

  if (!response.ok) {
    const apiErr = payload?.errors?.[0];
    const message = apiErr?.message || `Duffel API returned HTTP ${response.status}`;
    const status = response.status === 400 || response.status === 422 ? 400 : 502;
    throw new AppError(message, status, 'DUFFEL_API_ERROR', {
      duffelCode: apiErr?.code || null,
      duffelStatus: response.status,
    });
  }

  const rawOffers = payload?.data?.offers || [];
  return {
    offerRequestId: payload?.data?.id || null,
    liveMode: Boolean(payload?.data?.live_mode),
    offers: rawOffers.map((offer) =>
      mapDuffelOfferToSearchResult(offer, { travelClass: cabinClass, passengers: paxCount })
    ),
  };
}
