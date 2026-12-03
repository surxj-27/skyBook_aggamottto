import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiClient, extractErrorMessage } from '../api/client';
import AirportAutocomplete from '../components/AirportAutocomplete';
import { formatDateShort, formatINR, getInsightBadgeClass } from '../utils/formatters';

export default function FareCalendarPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [source, setSource] = useState(searchParams.get('source') || 'DEL');
  const [destination, setDestination] = useState(searchParams.get('destination') || 'BOM');
  const [travelClass, setTravelClass] = useState(
    searchParams.get('travelClass') === 'business' ? 'business' : 'economy'
  );
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function loadCalendar() {
      if (!source || !destination || source === destination) return;
      setLoading(true);
      setError('');
      try {
        const res = await apiClient.get('/flights/fare-calendar', {
          params: { source, destination, travelClass, days: 15 },
        });
        if (active) setData(res.data);
      } catch (err) {
        if (active) setError(extractErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    }
    loadCalendar();
    return () => {
      active = false;
    };
  }, [source, destination, travelClass]);

  return (
    <div className="container py-4">
      <div className="d-flex flex-wrap justify-content-between align-items-end mb-4 gap-3">
        <div>
          <h3 className="fw-bold mb-1">Price Insights &amp; Fare Calendar</h3>
          <p className="text-muted small mb-0">
            Compare lowest daily fares and identify Low, Typical, and High fare days across the
            next 15 days.
          </p>
        </div>
      </div>

      {/* Controls */}
      <div className="sb-card p-3 p-md-4 mb-4">
        <div className="row g-3 align-items-end">
          <div className="col-md-4">
            <AirportAutocomplete label="Origin" value={source} onChange={(c) => setSource(c)} />
          </div>
          <div className="col-md-4">
            <AirportAutocomplete
              label="Destination"
              value={destination}
              onChange={(c) => setDestination(c)}
            />
          </div>
          <div className="col-md-4">
            <label className="form-label small fw-semibold text-secondary mb-1">Travel Class</label>
            <select
              className="form-select"
              value={travelClass}
              onChange={(e) => setTravelClass(e.target.value)}
            >
              <option value="economy">Economy</option>
              <option value="business">Business</option>
            </select>
          </div>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {loading ? (
        <div className="sb-card p-5 text-center">
          <div className="spinner-border text-primary" />
        </div>
      ) : (
        data && (
          <>
            {data.summary && (
              <div className="row g-3 mb-4">
                <div className="col-md-4">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Lowest Dataset Fare</div>
                    <div className="fs-4 fw-bold text-success">
                      {formatINR(data.summary.lowestFare)}
                    </div>
                  </div>
                </div>
                <div className="col-md-4">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Typical Dataset Fare</div>
                    <div className="fs-4 fw-bold text-primary">
                      {formatINR(data.summary.typicalFare)}
                    </div>
                  </div>
                </div>
                <div className="col-md-4">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Highest Dataset Fare</div>
                    <div className="fs-4 fw-bold text-danger">
                      {formatINR(data.summary.highestFare)}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="sb-calendar-grid mb-3">
              {data.calendar.map((day) => (
                <div
                  key={day.date}
                  className={`sb-calendar-day ${day.cheapestFare ? '' : 'disabled'}`}
                  onClick={() => {
                    if (day.cheapestFare) {
                      navigate(
                        `/search?source=${source}&destination=${destination}&date=${day.date}&passengers=1&travelClass=${travelClass}`
                      );
                    }
                  }}
                >
                  <div className="small fw-semibold text-muted">{formatDateShort(day.date)}</div>
                  {day.cheapestFare ? (
                    <>
                      <div className="fs-5 fw-bold text-dark mt-2">
                        {formatINR(day.cheapestFare)}
                      </div>
                      <div className="d-flex justify-content-between align-items-center mt-2">
                        <span className={`badge rounded-pill ${getInsightBadgeClass(day.insight)}`}>
                          {day.insight}
                        </span>
                        <span className="text-muted" style={{ fontSize: '0.72rem' }}>
                          {day.flightCount} flight{day.flightCount > 1 ? 's' : ''}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="small text-muted mt-3">No flights</div>
                  )}
                </div>
              ))}
            </div>

            <div className="alert alert-light border small text-muted">
              <i className="bi bi-info-circle me-1" />
              {data.scopeNote}
            </div>
          </>
        )
      )}
    </div>
  );
}
