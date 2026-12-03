import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiClient, extractErrorMessage } from '../api/client';
import {
  formatCurrency,
  formatDateInput,
  formatDateShort,
  formatDuration,
  formatINR,
  formatTime,
  getInsightBadgeClass,
} from '../utils/formatters';

export default function SearchResultsPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const source = searchParams.get('source') || 'DEL';
  const destination = searchParams.get('destination') || 'BOM';
  const date =
    searchParams.get('date') || formatDateInput(new Date(Date.now() + 24 * 60 * 60 * 1000));
  const passengers = Number(searchParams.get('passengers') || 1);
  const travelClass = searchParams.get('travelClass') || 'economy';
  const initialMode = searchParams.get('mode') === 'demo' ? 'demo' : 'auto';

  const [mode, setMode] = useState(initialMode);
  const [flights, setFlights] = useState([]);
  const [facets, setFacets] = useState({ airlines: [], minPrice: 0, maxPrice: 0, currency: 'INR' });
  const [dataSource, setDataSource] = useState('duffel_test');
  const [isFallback, setIsFallback] = useState(false);
  const [fallbackReason, setFallbackReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filter & Sort states
  const [sortBy, setSortBy] = useState('cheapest');
  const [selectedAirlines, setSelectedAirlines] = useState([]);
  const [selectedStops, setSelectedStops] = useState([]);
  const [departureWindows, setDepartureWindows] = useState([]);
  const [arrivalWindows, setArrivalWindows] = useState([]);
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');

  useEffect(() => {
    let active = true;
    async function fetchFlights() {
      setLoading(true);
      setError('');
      try {
        const params = {
          source,
          destination,
          date,
          passengers,
          travelClass,
          sortBy,
          mode,
        };
        if (selectedAirlines.length) params.airline = selectedAirlines.join(',');
        if (selectedStops.length) params.stops = selectedStops.join(',');
        if (departureWindows.length) params.departureWindow = departureWindows.join(',');
        if (arrivalWindows.length) params.arrivalWindow = arrivalWindows.join(',');
        if (minPrice) params.minPrice = minPrice;
        if (maxPrice) params.maxPrice = maxPrice;

        const res = await apiClient.get('/flights/search', { params });
        if (active) {
          setFlights(res.data.flights || []);
          setDataSource(res.data.dataSource || 'demo_mongodb');
          setIsFallback(Boolean(res.data.isFallback));
          setFallbackReason(res.data.fallbackReason || '');
          if (res.data.facets) setFacets(res.data.facets);
        }
      } catch (err) {
        if (active) setError(extractErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    }
    fetchFlights();
    return () => {
      active = false;
    };
  }, [
    source,
    destination,
    date,
    passengers,
    travelClass,
    sortBy,
    mode,
    selectedAirlines,
    selectedStops,
    departureWindows,
    arrivalWindows,
    minPrice,
    maxPrice,
  ]);

  const toggleItem = (list, setList, value) => {
    setList(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  };

  const clearFilters = () => {
    setSelectedAirlines([]);
    setSelectedStops([]);
    setDepartureWindows([]);
    setArrivalWindows([]);
    setMinPrice('');
    setMaxPrice('');
    setSortBy('cheapest');
  };

  const handleModeSwitch = (nextMode) => {
    setMode(nextMode);
    clearFilters();
  };

  const activeCurrency = facets.currency || flights[0]?.currency || 'INR';

  return (
    <div className="container py-4">
      {/* Header Summary Bar */}
      <div className="sb-card p-3 p-md-4 mb-3 d-flex flex-wrap justify-content-between align-items-center gap-3">
        <div>
          <div className="d-flex align-items-center gap-2 fs-4 fw-bold text-dark">
            <span className="font-mono">{source}</span>
            <i className="bi bi-arrow-right text-primary" />
            <span className="font-mono">{destination}</span>
          </div>
          <div className="text-muted small">
            {formatDateShort(date)} • {passengers} Passenger{passengers > 1 ? 's' : ''} •{' '}
            <span className="text-capitalize">{travelClass}</span>
          </div>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-2">
          <div className="btn-group btn-group-sm" role="group" aria-label="Flight inventory source">
            <button
              type="button"
              className={`btn ${mode !== 'demo' ? 'btn-primary' : 'btn-outline-primary'}`}
              onClick={() => handleModeSwitch('auto')}
            >
              <i className="bi bi-globe2 me-1" /> Live Offers (Duffel)
            </button>
            <button
              type="button"
              className={`btn ${mode === 'demo' ? 'btn-primary' : 'btn-outline-primary'}`}
              onClick={() => handleModeSwitch('demo')}
            >
              <i className="bi bi-database me-1" /> Demo Flights (Bookable)
            </button>
          </div>
          <Link
            to={`/fare-calendar?source=${source}&destination=${destination}&travelClass=${travelClass}`}
            className="btn btn-outline-secondary btn-sm"
          >
            <i className="bi bi-calendar3 me-1" /> Fare Calendar
          </Link>
          <Link to="/" className="btn btn-light border btn-sm">
            <i className="bi bi-pencil me-1" /> Modify Search
          </Link>
        </div>
      </div>

      {/* Clear Source Banner (Never mix live & simulated) */}
      {!loading && !error && (
        <div
          className={`alert py-2 small d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4 ${
            dataSource === 'duffel_test'
              ? 'alert-info'
              : isFallback
              ? 'alert-warning'
              : 'alert-secondary'
          }`}
        >
          {dataSource === 'duffel_test' ? (
            <>
              <div>
                <span className="badge bg-primary me-2">DUFFEL TEST MODE</span>
                Showing live flight offers from Duffel&apos;s official API. These offers are live
                test-mode search results and are not reserved in SkyBook&apos;s local MongoDB seat
                inventory.
              </div>
              <button
                type="button"
                className="btn btn-sm btn-outline-primary text-nowrap"
                onClick={() => handleModeSwitch('demo')}
              >
                Switch to Demo Seat-Map Booking
              </button>
            </>
          ) : (
            <>
              <div>
                <span className="badge bg-dark me-2">
                  {isFallback ? 'DEMO FALLBACK (LOCAL MONGODB)' : 'DEMO INVENTORY (LOCAL MONGODB)'}
                </span>
                {isFallback
                  ? `Duffel live offers unavailable (${fallbackReason}). Showing seeded local MongoDB demo flights.`
                  : 'Showing seeded local MongoDB demo flights with interactive seat map, Razorpay checkout, PNR & PDF e-ticket.'}
              </div>
              {isFallback && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-dark text-nowrap"
                  onClick={() => handleModeSwitch('auto')}
                >
                  Retry Live Duffel Search
                </button>
              )}
            </>
          )}
        </div>
      )}

      <div className="row g-4">
        {/* Filters Sidebar */}
        <aside className="col-lg-3">
          <div className="sb-card p-3 sticky-top" style={{ top: '76px' }}>
            <div className="d-flex justify-content-between align-items-center mb-3">
              <h6 className="fw-bold mb-0">
                <i className="bi bi-funnel me-1" /> Filters
              </h6>
              <button type="button" className="btn btn-link btn-sm p-0" onClick={clearFilters}>
                Reset
              </button>
            </div>

            {/* Stops */}
            <div className="mb-3 pb-3 border-bottom">
              <div className="small fw-semibold text-secondary mb-2">Stops</div>
              {[
                { label: 'Non-stop', value: '0' },
                { label: '1 Stop', value: '1' },
                { label: '2+ Stops', value: '2+' },
              ].map((s) => (
                <div className="form-check small" key={s.value}>
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={`stop-${s.value}`}
                    checked={selectedStops.includes(s.value)}
                    onChange={() => toggleItem(selectedStops, setSelectedStops, s.value)}
                  />
                  <label className="form-check-label" htmlFor={`stop-${s.value}`}>
                    {s.label}
                  </label>
                </div>
              ))}
            </div>

            {/* Airlines */}
            <div className="mb-3 pb-3 border-bottom">
              <div className="small fw-semibold text-secondary mb-2">Airlines</div>
              {facets.airlines.length === 0 ? (
                <div className="text-muted small">No airline filters available</div>
              ) : (
                facets.airlines.map((airline) => (
                  <div className="form-check small" key={airline}>
                    <input
                      className="form-check-input"
                      type="checkbox"
                      id={`airline-${airline}`}
                      checked={selectedAirlines.includes(airline)}
                      onChange={() => toggleItem(selectedAirlines, setSelectedAirlines, airline)}
                    />
                    <label className="form-check-label" htmlFor={`airline-${airline}`}>
                      {airline}
                    </label>
                  </div>
                ))
              )}
            </div>

            {/* Departure Time */}
            <div className="mb-3 pb-3 border-bottom">
              <div className="small fw-semibold text-secondary mb-2">Departure Time</div>
              {[
                { label: 'Morning (05:00 - 12:00)', value: 'morning' },
                { label: 'Afternoon (12:00 - 17:00)', value: 'afternoon' },
                { label: 'Evening (17:00 - 21:00)', value: 'evening' },
                { label: 'Night (21:00 - 05:00)', value: 'night' },
              ].map((win) => (
                <div className="form-check small" key={win.value}>
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={`dep-${win.value}`}
                    checked={departureWindows.includes(win.value)}
                    onChange={() =>
                      toggleItem(departureWindows, setDepartureWindows, win.value)
                    }
                  />
                  <label className="form-check-label" htmlFor={`dep-${win.value}`}>
                    {win.label}
                  </label>
                </div>
              ))}
            </div>

            {/* Arrival Time */}
            <div className="mb-3 pb-3 border-bottom">
              <div className="small fw-semibold text-secondary mb-2">Arrival Time</div>
              {[
                { label: 'Morning (05:00 - 12:00)', value: 'morning' },
                { label: 'Afternoon (12:00 - 17:00)', value: 'afternoon' },
                { label: 'Evening (17:00 - 21:00)', value: 'evening' },
                { label: 'Night (21:00 - 05:00)', value: 'night' },
              ].map((win) => (
                <div className="form-check small" key={`arr-${win.value}`}>
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={`arr-${win.value}`}
                    checked={arrivalWindows.includes(win.value)}
                    onChange={() => toggleItem(arrivalWindows, setArrivalWindows, win.value)}
                  />
                  <label className="form-check-label" htmlFor={`arr-${win.value}`}>
                    {win.label}
                  </label>
                </div>
              ))}
            </div>

            {/* Price Range */}
            <div>
              <div className="small fw-semibold text-secondary mb-2">
                Price Range ({activeCurrency})
              </div>
              <div className="row g-2">
                <div className="col-6">
                  <label
                    htmlFor="min-price-input"
                    className="form-label mb-1 text-muted"
                    style={{ fontSize: '0.72rem' }}
                  >
                    Min
                  </label>
                  <input
                    id="min-price-input"
                    type="number"
                    className="form-control form-control-sm"
                    placeholder={facets.minPrice ? String(facets.minPrice) : 'Min'}
                    value={minPrice}
                    onChange={(e) => setMinPrice(e.target.value)}
                  />
                </div>
                <div className="col-6">
                  <label
                    htmlFor="max-price-input"
                    className="form-label mb-1 text-muted"
                    style={{ fontSize: '0.72rem' }}
                  >
                    Max
                  </label>
                  <input
                    id="max-price-input"
                    type="number"
                    className="form-control form-control-sm"
                    placeholder={facets.maxPrice ? String(facets.maxPrice) : 'Max'}
                    value={maxPrice}
                    onChange={(e) => setMaxPrice(e.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>
        </aside>

        {/* Results Column */}
        <section className="col-lg-9">
          {/* Sort Bar */}
          <div className="sb-card p-3 mb-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
            <div className="small fw-semibold text-muted">
              {loading
                ? 'Searching flights...'
                : `${flights.length} ${dataSource === 'duffel_test' ? 'live offer(s)' : 'flight(s)'} available`}
            </div>
            <div className="btn-group btn-group-sm" role="group" aria-label="Sort flights">
              {[
                { key: 'cheapest', label: 'Cheapest' },
                { key: 'fastest', label: 'Fastest' },
                { key: 'earliest', label: 'Earliest Departure' },
              ].map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className={`btn ${sortBy === s.key ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setSortBy(s.key)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {error && <div className="alert alert-danger">{error}</div>}

          {loading ? (
            <div className="sb-card p-5 text-center">
              <div className="spinner-border text-primary mb-2" role="status" />
              <div className="text-muted small">
                {mode === 'demo'
                  ? 'Fetching demo seat inventory...'
                  : 'Fetching live offers from Duffel Test Mode...'}
              </div>
            </div>
          ) : flights.length === 0 ? (
            <div className="sb-card p-5 text-center">
              <i className="bi bi-airplane text-muted display-5 d-block mb-3" />
              <h5 className="fw-bold">No matching flights found</h5>
              <p className="text-muted small mb-3">
                Try clearing filters, checking the Fare Calendar, or switching inventory source.
              </p>
              <div className="d-flex justify-content-center gap-2">
                <Link
                  to={`/fare-calendar?source=${source}&destination=${destination}&travelClass=${travelClass}`}
                  className="btn btn-primary btn-sm"
                >
                  Open Fare Calendar
                </Link>
                {mode !== 'demo' && (
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    onClick={() => handleModeSwitch('demo')}
                  >
                    View Demo Flights
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="d-flex flex-column gap-3">
              {flights.map((flight) => {
                const isDuffel = flight.dataSource === 'duffel_test';
                const currency = flight.currency || 'INR';

                return (
                  <div className="sb-card sb-flight-card p-3 p-md-4" key={flight._id}>
                    <div className="row align-items-center g-3">
                      <div className="col-md-3">
                        <div className="d-flex align-items-center gap-2">
                          {isDuffel && flight.airlineLogoUrl && (
                            <img
                              src={flight.airlineLogoUrl}
                              alt={flight.airline}
                              width={24}
                              height={24}
                              className="rounded"
                            />
                          )}
                          <div>
                            <div className="fw-bold text-dark">{flight.airline}</div>
                            <div className="text-muted small font-mono">{flight.flightNumber}</div>
                          </div>
                        </div>
                        <div className="d-flex flex-wrap gap-1 mt-2">
                          {isDuffel ? (
                            <span className="badge rounded-pill bg-info-subtle text-info-emphasis border border-info-subtle">
                              Duffel Test Offer
                            </span>
                          ) : (
                            <span
                              className={`badge rounded-pill ${getInsightBadgeClass(
                                flight.priceInsight
                              )}`}
                            >
                              {flight.priceInsight} Fare
                            </span>
                          )}
                          <span className="badge rounded-pill bg-light text-dark border text-capitalize">
                            {flight.travelClass}
                          </span>
                        </div>
                      </div>

                      <div className="col-md-5">
                        <div className="d-flex align-items-center justify-content-between text-center">
                          <div>
                            <div className="fs-4 fw-bold font-mono">
                              {formatTime(flight.departureTime)}
                            </div>
                            <div className="small text-muted">{flight.source}</div>
                          </div>

                          <div className="px-2 flex-grow-1">
                            <div className="small text-muted">
                              {formatDuration(flight.duration)}
                            </div>
                            <div className="border-top border-2 my-1 position-relative" />
                            <div className="small text-primary fw-semibold">
                              {flight.stops === 0
                                ? 'Non-stop'
                                : `${flight.stops} stop${flight.stops > 1 ? 's' : ''}`}
                            </div>
                          </div>

                          <div>
                            <div className="fs-4 fw-bold font-mono">
                              {formatTime(flight.arrivalTime)}
                            </div>
                            <div className="small text-muted">{flight.destination}</div>
                          </div>
                        </div>
                      </div>

                      <div className="col-md-4 text-md-end">
                        <div className="fs-4 fw-bold text-primary">
                          {formatCurrency(flight.fare, currency)}
                        </div>
                        <div className="small text-muted mb-2">
                          per passenger ({currency})
                          {isDuffel ? (
                            <>
                              {passengers > 1 && (
                                <> • Total {formatCurrency(flight.totalAmount, currency)}</>
                              )}
                            </>
                          ) : (
                            <>
                              {' '}
                              •{' '}
                              <span className="text-success fw-semibold">
                                {flight.availableSeats} seats left
                              </span>
                            </>
                          )}
                        </div>

                        {isDuffel ? (
                          <div className="d-flex flex-column align-items-md-end gap-1">
                            <span className="badge bg-light text-secondary border">
                              External Live Search Offer (Not in MongoDB)
                            </span>
                            <button
                              type="button"
                              className="btn btn-outline-primary btn-sm mt-1"
                              onClick={() => handleModeSwitch('demo')}
                            >
                              Book via Demo Seat Map
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary w-100 w-md-auto px-4 fw-semibold"
                            onClick={() =>
                              navigate(
                                `/book/${flight._id}?travelClass=${travelClass}&passengers=${passengers}`
                              )
                            }
                          >
                            Select Seats <i className="bi bi-arrow-right ms-1" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
