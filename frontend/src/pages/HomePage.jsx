import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AirportAutocomplete from '../components/AirportAutocomplete';
import { formatDateInput } from '../utils/formatters';

const POPULAR_ROUTES = [
  { source: 'DEL', destination: 'BOM', label: 'New Delhi → Mumbai' },
  { source: 'BOM', destination: 'DEL', label: 'Mumbai → New Delhi' },
  { source: 'DEL', destination: 'BLR', label: 'New Delhi → Bengaluru' },
  { source: 'BOM', destination: 'GOI', label: 'Mumbai → Goa' },
  { source: 'DEL', destination: 'HYD', label: 'New Delhi → Hyderabad' },
];

export default function HomePage() {
  const navigate = useNavigate();
  const tomorrow = formatDateInput(new Date(Date.now() + 24 * 60 * 60 * 1000));

  const [source, setSource] = useState('DEL');
  const [destination, setDestination] = useState('BOM');
  const [date, setDate] = useState(tomorrow);
  const [passengers, setPassengers] = useState(1);
  const [travelClass, setTravelClass] = useState('economy');
  const [error, setError] = useState('');

  const handleSwap = () => {
    setSource(destination);
    setDestination(source);
  };

  const handleSearch = (e) => {
    e.preventDefault();
    setError('');
    if (!source || !destination || !date) {
      setError('Please select origin, destination, and departure date.');
      return;
    }
    if (source === destination) {
      setError('Origin and destination airports cannot be the same.');
      return;
    }

    const params = new URLSearchParams({
      source,
      destination,
      date,
      passengers: String(passengers),
      travelClass,
    });
    navigate(`/search?${params.toString()}`);
  };

  const handleQuickRoute = (route) => {
    const params = new URLSearchParams({
      source: route.source,
      destination: route.destination,
      date: tomorrow,
      passengers: '1',
      travelClass: 'economy',
    });
    navigate(`/search?${params.toString()}`);
  };

  return (
    <div>
      {/* Hero Banner */}
      <section className="sb-hero">
        <div className="container position-relative" style={{ zIndex: 2 }}>
          <div className="row align-items-center">
            <div className="col-lg-8">
              <span className="badge bg-info text-dark fw-bold mb-3 px-3 py-2 rounded-pill">
                <i className="bi bi-shield-check me-1" /> Zero Double-Booking Guarantee
              </span>
              <h1 className="display-5 fw-bold mb-3">
                Search, book and board — without ever selling a seat twice.
              </h1>
              <p className="lead text-light opacity-75 mb-0">
                Compare fares, pick your exact seat on an interactive cabin map, pay via verified
                Razorpay checkout, and board with an instant QR boarding pass.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Search Card */}
      <div className="container pb-5">
        <div className="sb-search-card p-4 p-md-4 mb-5">
          {error && <div className="alert alert-danger py-2 small">{error}</div>}
          <form onSubmit={handleSearch}>
            <div className="row g-2 align-items-end">
              <div className="col-12 col-lg-3">
                <AirportAutocomplete
                  id="search-source"
                  label="From (Origin)"
                  value={source}
                  onChange={(code) => setSource(code)}
                />
              </div>

              <div className="col-12 col-lg-auto d-flex justify-content-center">
                <button
                  type="button"
                  className="btn btn-outline-secondary rounded-circle"
                  style={{ width: 38, height: 38, padding: 0 }}
                  onClick={handleSwap}
                  title="Swap origin and destination"
                  aria-label="Swap origin and destination"
                >
                  <i className="bi bi-arrow-left-right" />
                </button>
              </div>

              <div className="col-12 col-lg-3">
                <AirportAutocomplete
                  id="search-destination"
                  label="To (Destination)"
                  value={destination}
                  onChange={(code) => setDestination(code)}
                />
              </div>

              <div className="col-12 col-md-4 col-lg-2">
                <label htmlFor="search-date" className="form-label small fw-semibold text-secondary mb-1">
                  Departure Date
                </label>
                <input
                  id="search-date"
                  type="date"
                  className="form-control"
                  min={formatDateInput(new Date())}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </div>

              <div className="col-6 col-md-4 col-lg-1" style={{ minWidth: 88 }}>
                <label htmlFor="search-pax" className="form-label small fw-semibold text-secondary mb-1">
                  Pax
                </label>
                <select
                  id="search-pax"
                  className="form-select"
                  value={passengers}
                  onChange={(e) => setPassengers(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-6 col-md-4 col-lg-2">
                <label htmlFor="search-class" className="form-label small fw-semibold text-secondary mb-1">
                  Class
                </label>
                <select
                  id="search-class"
                  className="form-select"
                  value={travelClass}
                  onChange={(e) => setTravelClass(e.target.value)}
                >
                  <option value="economy">Economy</option>
                  <option value="business">Business</option>
                </select>
              </div>
            </div>

            <div className="d-flex flex-wrap justify-content-between align-items-center mt-4 gap-3">
              <div className="d-flex flex-wrap align-items-center gap-2">
                <span className="small text-muted fw-semibold">Popular:</span>
                {POPULAR_ROUTES.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    className="btn btn-sm btn-light border"
                    onClick={() => handleQuickRoute(r)}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <div className="d-flex gap-2">
                <Link
                  to={`/fare-calendar?source=${source}&destination=${destination}&travelClass=${travelClass}`}
                  className="btn btn-outline-primary px-3"
                >
                  <i className="bi bi-calendar3 me-1" /> Price Calendar
                </Link>
                <button type="submit" className="btn btn-primary px-4 fw-semibold">
                  <i className="bi bi-search me-1" /> Search Flights
                </button>
              </div>
            </div>
          </form>
        </div>

        {/* Highlights */}
        <div className="row g-4">
          <div className="col-md-4">
            <div className="sb-card p-4 h-100">
              <div className="text-primary fs-3 mb-2">
                <i className="bi bi-lock-fill" />
              </div>
              <h5 className="fw-bold">Concurrency-Safe Seat Locks</h5>
              <p className="text-muted small mb-0">
                Every seat is uniquely indexed and reserved inside atomic MongoDB transactions with
                a 10-minute payment hold and automatic background release.
              </p>
            </div>
          </div>
          <div className="col-md-4">
            <div className="sb-card p-4 h-100">
              <div className="text-success fs-3 mb-2">
                <i className="bi bi-credit-card-2-front-fill" />
              </div>
              <h5 className="fw-bold">Server-Verified Razorpay Checkout</h5>
              <p className="text-muted small mb-0">
                Booking confirmation and PNR generation occur only after HMAC-SHA256 signature and
                Razorpay API amount &amp; status verification.
              </p>
            </div>
          </div>
          <div className="col-md-4">
            <div className="sb-card p-4 h-100">
              <div className="text-info fs-3 mb-2">
                <i className="bi bi-qr-code" />
              </div>
              <h5 className="fw-bold">PDF E-Tickets &amp; QR Boarding Pass</h5>
              <p className="text-muted small mb-0">
                Download your electronic ticket immediately after checkout, manage trips, or check
                in online to generate a scannable QR boarding pass.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
