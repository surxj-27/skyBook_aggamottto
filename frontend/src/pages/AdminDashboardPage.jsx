import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient, extractErrorMessage } from '../api/client';
import { formatDateShort, formatINR, formatTime } from '../utils/formatters';

const FLIGHTS_PER_PAGE = 20;

export default function AdminDashboardPage() {
  const [tab, setTab] = useState('analytics');
  const [analytics, setAnalytics] = useState(null);
  const [flights, setFlights] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [disruptionData, setDisruptionData] = useState({ summary: null, offers: [] });
  const [disruptionFilter, setDisruptionFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [flightQuery, setFlightQuery] = useState('');
  const [flightPage, setFlightPage] = useState(1);

  // Add flight form
  const [newFlight, setNewFlight] = useState({
    airline: 'IndiGo',
    flightNumber: '',
    source: 'DEL',
    destination: 'BOM',
    departureTime: '',
    arrivalTime: '',
    stops: 0,
    economyFare: 4999,
    businessFare: 13999,
    gate: 'A12',
    terminal: 'T3',
  });

  // Inline fare edit
  const [editingFareFlightId, setEditingFareFlightId] = useState(null);
  const [fareEdit, setFareEdit] = useState({ economy: '', business: '' });
  const [onlyBookedFlights, setOnlyBookedFlights] = useState(false);

  // Inline flight cancellation modal/panel (avoids browser prompt blocking)
  const [cancelTargetFlight, setCancelTargetFlight] = useState(null);
  const [cancelReason, setCancelReason] = useState(
    'Operational disruption / Flight cancelled by airline administrator'
  );
  const [cancellingFlight, setCancellingFlight] = useState(false);

  const filteredFlights = useMemo(() => {
    const q = flightQuery.trim().toLowerCase();
    return flights.filter((f) => {
      if (onlyBookedFlights && (f.bookedSeats || 0) <= 0) return false;
      if (!q) return true;
      return (
        f.airline?.toLowerCase().includes(q) ||
        f.flightNumber?.toLowerCase().includes(q) ||
        f.source?.toLowerCase().includes(q) ||
        f.destination?.toLowerCase().includes(q)
      );
    });
  }, [flights, flightQuery, onlyBookedFlights]);

  const totalFlightPages = Math.max(1, Math.ceil(filteredFlights.length / FLIGHTS_PER_PAGE));
  const safeFlightPage = Math.min(flightPage, totalFlightPages);
  const pagedFlights = useMemo(() => {
    const start = (safeFlightPage - 1) * FLIGHTS_PER_PAGE;
    return filteredFlights.slice(start, start + FLIGHTS_PER_PAGE);
  }, [filteredFlights, safeFlightPage]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [analyticsRes, flightsRes, bookingsRes, disruptionsRes] = await Promise.all([
        apiClient.get('/admin/analytics'),
        apiClient.get('/admin/flights'),
        apiClient.get('/admin/bookings'),
        apiClient.get('/admin/disruptions'),
      ]);
      setAnalytics(analyticsRes.data.analytics);
      setFlights(flightsRes.data.flights || []);
      setBookings(bookingsRes.data.bookings || []);
      setDisruptionData({
        summary: disruptionsRes.data.summary || null,
        offers: disruptionsRes.data.offers || [],
      });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateFlight = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    try {
      await apiClient.post('/admin/flights', newFlight);
      setSuccessMsg(`Flight ${newFlight.flightNumber} created with 84 seats.`);
      setNewFlight({ ...newFlight, flightNumber: '' });
      await loadAll();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleSaveFare = async (flightId) => {
    setError('');
    setSuccessMsg('');
    try {
      await apiClient.patch(`/admin/flights/${flightId}/fare`, {
        economy: Number(fareEdit.economy),
        business: Number(fareEdit.business),
      });
      setEditingFareFlightId(null);
      setSuccessMsg('Flight fares updated.');
      await loadAll();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleOpenCancelFlight = (flight) => {
    setCancelTargetFlight(flight);
    setCancelReason('Operational disruption / Flight cancelled by airline administrator');
    setError('');
    setSuccessMsg('');
  };

  const handleConfirmCancelFlight = async (e) => {
    e.preventDefault();
    if (!cancelTargetFlight) return;
    setCancellingFlight(true);
    setError('');
    setSuccessMsg('');
    try {
      const res = await apiClient.patch(`/admin/flights/${cancelTargetFlight._id}/cancel`, {
        reason: cancelReason.trim() || 'Flight cancelled by airline administrator',
      });
      setSuccessMsg(
        `Flight ${cancelTargetFlight.flightNumber} cancelled. Affected confirmed bookings: ${res.data.affectedConfirmedBookings}. Rebooking offers created: ${res.data.offersCreated}.`
      );
      setCancelTargetFlight(null);
      await loadAll();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setCancellingFlight(false);
    }
  };

  const handleCancelBooking = async (bookingId) => {
    if (!window.confirm('Cancel and refund this passenger booking?')) return;
    setError('');
    setSuccessMsg('');
    try {
      await apiClient.post(`/admin/bookings/${bookingId}/cancel`, {
        reason: 'Cancelled by administrator',
      });
      setSuccessMsg('Booking cancelled and seats released.');
      await loadAll();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  return (
    <div className="container py-4">
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-4 gap-3">
        <div>
          <h3 className="fw-bold mb-1">Airline Operations &amp; Admin Dashboard</h3>
          <p className="text-muted small mb-0">
            Manage flight schedules, fares, bookings, load factors, and route revenue.
          </p>
        </div>

        <div className="btn-group flex-wrap">
          {[
            { id: 'analytics', label: 'Analytics & Revenue' },
            { id: 'flights', label: `Flights (${flights.length})` },
            { id: 'bookings', label: `Bookings (${bookings.length})` },
            {
              id: 'disruptions',
              label: `Disruptions & Rebooking (${disruptionData.offers.length})`,
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`btn ${tab === item.id ? 'btn-primary' : 'btn-outline-primary'}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {successMsg && <div className="alert alert-success">{successMsg}</div>}

      {loading ? (
        <div className="sb-card p-5 text-center">
          <div className="spinner-border text-primary" />
        </div>
      ) : (
        <>
          {tab === 'analytics' && analytics && (
            <>
              <div className="row g-3 mb-4">
                <div className="col-6 col-lg-3">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Total Confirmed Revenue</div>
                    <div className="fs-4 fw-bold text-success">
                      {formatINR(analytics.totalRevenue)}
                    </div>
                  </div>
                </div>
                <div className="col-6 col-lg-3">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Confirmed Bookings</div>
                    <div className="fs-4 fw-bold text-primary">{analytics.confirmedBookings}</div>
                    <div className="small text-muted">
                      {analytics.checkedInCount} checked-in
                    </div>
                  </div>
                </div>
                <div className="col-6 col-lg-3">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Overall Load Factor</div>
                    <div className="fs-4 fw-bold text-dark">{analytics.overallLoadFactor}%</div>
                    <div className="small text-muted">
                      {analytics.bookedSeats}/{analytics.totalSeats} seats booked
                    </div>
                  </div>
                </div>
                <div className="col-6 col-lg-3">
                  <div className="sb-card p-3">
                    <div className="small text-muted">Active Flights</div>
                    <div className="fs-4 fw-bold text-dark">{analytics.activeFlights}</div>
                    <div className="small text-muted">
                      {analytics.cancelledFlights} cancelled
                    </div>
                  </div>
                </div>
              </div>

              <div className="sb-card p-4">
                <h5 className="fw-bold mb-3">Revenue per Route</h5>
                {analytics.revenuePerRoute.length === 0 ? (
                  <p className="text-muted small mb-0">
                    No confirmed booking revenue recorded yet.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="table align-middle mb-0">
                      <thead>
                        <tr className="small text-muted">
                          <th>Route</th>
                          <th>Confirmed Bookings</th>
                          <th>Seats Sold</th>
                          <th className="text-end">Revenue</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analytics.revenuePerRoute.map((r) => (
                          <tr key={r.route}>
                            <td className="fw-bold font-mono">{r.route}</td>
                            <td>{r.bookings}</td>
                            <td>{r.passengers}</td>
                            <td className="text-end fw-bold text-success">
                              {formatINR(r.revenue)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'flights' && (
            <>
              <div className="sb-card p-4 mb-4">
                <h5 className="fw-bold mb-3">Add New Flight</h5>
                <form onSubmit={handleCreateFlight} className="row g-2 align-items-end">
                  <div className="col-md-2">
                    <label className="form-label small fw-semibold">Airline</label>
                    <input
                      type="text"
                      className="form-control form-control-sm"
                      value={newFlight.airline}
                      onChange={(e) => setNewFlight({ ...newFlight, airline: e.target.value })}
                      required
                    />
                  </div>
                  <div className="col-md-2">
                    <label className="form-label small fw-semibold">Flight No</label>
                    <input
                      type="text"
                      className="form-control form-control-sm font-mono text-uppercase"
                      placeholder="6E-990"
                      value={newFlight.flightNumber}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, flightNumber: e.target.value.toUpperCase() })
                      }
                      required
                    />
                  </div>
                  <div className="col-6 col-md-1">
                    <label className="form-label small fw-semibold">From</label>
                    <input
                      type="text"
                      maxLength={3}
                      className="form-control form-control-sm font-mono text-uppercase"
                      value={newFlight.source}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, source: e.target.value.toUpperCase() })
                      }
                      required
                    />
                  </div>
                  <div className="col-6 col-md-1">
                    <label className="form-label small fw-semibold">To</label>
                    <input
                      type="text"
                      maxLength={3}
                      className="form-control form-control-sm font-mono text-uppercase"
                      value={newFlight.destination}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, destination: e.target.value.toUpperCase() })
                      }
                      required
                    />
                  </div>
                  <div className="col-md-2">
                    <label className="form-label small fw-semibold">Departure</label>
                    <input
                      type="datetime-local"
                      className="form-control form-control-sm"
                      value={newFlight.departureTime}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, departureTime: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="col-md-2">
                    <label className="form-label small fw-semibold">Arrival</label>
                    <input
                      type="datetime-local"
                      className="form-control form-control-sm"
                      value={newFlight.arrivalTime}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, arrivalTime: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="col-6 col-md-1">
                    <label className="form-label small fw-semibold">Eco ₹</label>
                    <input
                      type="number"
                      className="form-control form-control-sm"
                      value={newFlight.economyFare}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, economyFare: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="col-6 col-md-1">
                    <label className="form-label small fw-semibold">Biz ₹</label>
                    <input
                      type="number"
                      className="form-control form-control-sm"
                      value={newFlight.businessFare}
                      onChange={(e) =>
                        setNewFlight({ ...newFlight, businessFare: e.target.value })
                      }
                      required
                    />
                  </div>
                  <div className="col-12 mt-2">
                    <button type="submit" className="btn btn-primary btn-sm px-3">
                      <i className="bi bi-plus-circle me-1" /> Create Flight &amp; Seat Map
                    </button>
                  </div>
                </form>
              </div>

              <div className="sb-card p-3">
                {cancelTargetFlight && (
                  <form
                    onSubmit={handleConfirmCancelFlight}
                    className="alert alert-warning border-warning mb-3"
                    aria-label="Confirm flight cancellation"
                  >
                    <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
                      <div>
                        <strong>
                          Confirm Cancellation of {cancelTargetFlight.airline}{' '}
                          {cancelTargetFlight.flightNumber} ({cancelTargetFlight.source} →{' '}
                          {cancelTargetFlight.destination})
                        </strong>
                        <div className="small text-muted">
                          All confirmed bookings on this flight will stay intact and automatically
                          receive Rebooking Offers with eligible alternative flights.
                        </div>
                      </div>
                    </div>
                    <div className="row g-2 align-items-center">
                      <div className="col-md-7">
                        <input
                          type="text"
                          className="form-control form-control-sm"
                          placeholder="Cancellation reason"
                          aria-label="Cancellation reason"
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          required
                        />
                      </div>
                      <div className="col-md-5 d-flex gap-2 justify-content-md-end">
                        <button
                          type="submit"
                          className="btn btn-danger btn-sm fw-semibold"
                          disabled={cancellingFlight}
                        >
                          {cancellingFlight ? 'Cancelling Flight...' : 'Confirm Cancel Flight'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-light btn-sm border"
                          disabled={cancellingFlight}
                          onClick={() => setCancelTargetFlight(null)}
                        >
                          Keep Flight
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <input
                      type="search"
                      className="form-control form-control-sm"
                      style={{ maxWidth: 260 }}
                      placeholder="Filter by airline, flight no, or code..."
                      value={flightQuery}
                      onChange={(e) => {
                        setFlightQuery(e.target.value);
                        setFlightPage(1);
                      }}
                    />
                    <button
                      type="button"
                      className={`btn btn-sm ${
                        onlyBookedFlights ? 'btn-dark' : 'btn-outline-secondary'
                      }`}
                      onClick={() => {
                        setOnlyBookedFlights((prev) => !prev);
                        setFlightPage(1);
                      }}
                    >
                      With Booked Seats Only
                    </button>
                  </div>
                  <div className="d-flex align-items-center gap-2 small text-muted">
                    <span>
                      Page {safeFlightPage} of {totalFlightPages} ({filteredFlights.length} flights)
                    </span>
                    <button
                      type="button"
                      className="btn btn-outline-secondary btn-sm"
                      disabled={safeFlightPage <= 1}
                      onClick={() => setFlightPage((p) => Math.max(1, p - 1))}
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline-secondary btn-sm"
                      disabled={safeFlightPage >= totalFlightPages}
                      onClick={() => setFlightPage((p) => Math.min(totalFlightPages, p + 1))}
                    >
                      Next
                    </button>
                  </div>
                </div>
                <div className="table-responsive">
                  <table className="table align-middle small mb-0">
                    <thead>
                      <tr className="text-muted">
                        <th>Flight</th>
                        <th>Route</th>
                        <th>Schedule</th>
                        <th>Load Factor</th>
                        <th>Fares (Eco / Biz)</th>
                        <th>Status</th>
                        <th className="text-end">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedFlights.map((f) => (
                        <tr key={f._id}>
                          <td>
                            <div className="fw-bold">{f.airline}</div>
                            <div className="font-mono text-muted">{f.flightNumber}</div>
                          </td>
                          <td className="font-mono fw-semibold">
                            {f.source} → {f.destination}
                          </td>
                          <td>
                            <div>{formatDateShort(f.departureTime)}</div>
                            <div className="text-muted">
                              {formatTime(f.departureTime)} - {formatTime(f.arrivalTime)}
                            </div>
                          </td>
                          <td>
                            <span className="fw-semibold">{f.loadFactor}%</span>
                            <div className="text-muted" style={{ fontSize: '0.72rem' }}>
                              {f.bookedSeats}/{f.totalSeats} booked
                            </div>
                          </td>
                          <td>
                            {editingFareFlightId === f._id ? (
                              <div className="d-flex gap-1">
                                <input
                                  type="number"
                                  className="form-control form-control-sm"
                                  style={{ width: 85 }}
                                  value={fareEdit.economy}
                                  onChange={(e) =>
                                    setFareEdit({ ...fareEdit, economy: e.target.value })
                                  }
                                />
                                <input
                                  type="number"
                                  className="form-control form-control-sm"
                                  style={{ width: 85 }}
                                  value={fareEdit.business}
                                  onChange={(e) =>
                                    setFareEdit({ ...fareEdit, business: e.target.value })
                                  }
                                />
                              </div>
                            ) : (
                              <div>
                                {formatINR(f.fares?.economy)} / {formatINR(f.fares?.business)}
                              </div>
                            )}
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                f.status === 'cancelled' ? 'bg-danger' : 'bg-success'
                              }`}
                            >
                              {f.status}
                            </span>
                          </td>
                          <td className="text-end">
                            <div className="d-inline-flex gap-1">
                              {editingFareFlightId === f._id ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-success btn-sm"
                                    onClick={() => handleSaveFare(f._id)}
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-light btn-sm"
                                    onClick={() => setEditingFareFlightId(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-outline-primary btn-sm"
                                  disabled={f.status === 'cancelled'}
                                  onClick={() => {
                                    setEditingFareFlightId(f._id);
                                    setFareEdit({
                                      economy: f.fares?.economy || '',
                                      business: f.fares?.business || '',
                                    });
                                  }}
                                >
                                  Edit Fare
                                </button>
                              )}
                              {f.status !== 'cancelled' && (
                                <button
                                  type="button"
                                  className="btn btn-outline-danger btn-sm"
                                  onClick={() => handleOpenCancelFlight(f)}
                                >
                                  Cancel Flight
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {tab === 'bookings' && (
            <div className="sb-card p-3">
              <div className="table-responsive">
                <table className="table align-middle small mb-0">
                  <thead>
                    <tr className="text-muted">
                      <th>PNR</th>
                      <th>Passenger Account</th>
                      <th>Flight</th>
                      <th>Seats</th>
                      <th>Total</th>
                      <th>Status</th>
                      <th className="text-end">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map((b) => (
                      <tr key={b._id}>
                        <td className="font-mono fw-bold">{b.pnr || '—'}</td>
                        <td>
                          <div>{b.userId?.name || 'User'}</div>
                          <div className="text-muted">{b.userId?.email}</div>
                        </td>
                        <td>
                          {b.flightId ? (
                            <>
                              <div className="fw-semibold">
                                {b.flightId.source} → {b.flightId.destination}
                              </div>
                              <div className="text-muted font-mono">
                                {b.flightId.flightNumber}
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="font-mono">
                          {b.selectedSeats?.map((s) => s.seatNo).join(', ')}
                        </td>
                        <td className="fw-semibold">{formatINR(b.totalFare)}</td>
                        <td>
                          <div className="d-flex flex-column align-items-start gap-1">
                            <span
                              className={`badge ${
                                b.bookingStatus === 'CONFIRMED'
                                  ? 'bg-success'
                                  : b.bookingStatus === 'CANCELLED'
                                  ? 'bg-danger'
                                  : 'bg-secondary'
                              }`}
                            >
                              {b.bookingStatus}
                            </span>
                            {b.disruptionStatus && b.disruptionStatus !== 'NONE' && (
                              <span
                                className={`badge ${
                                  b.disruptionStatus === 'REBOOKED'
                                    ? 'bg-primary'
                                    : b.disruptionStatus === 'DISRUPTION_REJECTED'
                                    ? 'bg-danger-subtle text-danger-emphasis'
                                    : 'bg-warning text-dark'
                                }`}
                              >
                                {b.disruptionStatus}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="text-end">
                          {b.bookingStatus === 'CONFIRMED' && (
                            <button
                              type="button"
                              className="btn btn-outline-danger btn-sm"
                              onClick={() => handleCancelBooking(b._id)}
                            >
                              Cancel &amp; Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {tab === 'disruptions' && (
            <>
              {disruptionData.summary && (
                <div className="row g-3 mb-4">
                  <div className="col-6 col-md-3">
                    <div className="sb-card p-3">
                      <div className="small text-muted">Pending Offers</div>
                      <div className="fs-4 fw-bold text-warning-emphasis">
                        {disruptionData.summary.pending}
                      </div>
                    </div>
                  </div>
                  <div className="col-6 col-md-3">
                    <div className="sb-card p-3">
                      <div className="small text-muted">Accepted Offers</div>
                      <div className="fs-4 fw-bold text-success">
                        {disruptionData.summary.accepted}
                      </div>
                    </div>
                  </div>
                  <div className="col-6 col-md-3">
                    <div className="sb-card p-3">
                      <div className="small text-muted">Rejected Offers</div>
                      <div className="fs-4 fw-bold text-danger">
                        {disruptionData.summary.rejected}
                      </div>
                    </div>
                  </div>
                  <div className="col-6 col-md-3">
                    <div className="sb-card p-3">
                      <div className="small text-muted">Expired Offers</div>
                      <div className="fs-4 fw-bold text-secondary">
                        {disruptionData.summary.expired}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="sb-card p-3">
                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                  <h5 className="fw-bold mb-0">Affected Bookings &amp; Rebooking Offers</h5>
                  <div className="btn-group btn-group-sm">
                    {['ALL', 'PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED'].map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={`btn ${
                          disruptionFilter === st ? 'btn-primary' : 'btn-outline-secondary'
                        }`}
                        onClick={() => setDisruptionFilter(st)}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                {disruptionData.offers.filter(
                  (o) => disruptionFilter === 'ALL' || o.status === disruptionFilter
                ).length === 0 ? (
                  <p className="text-muted small mb-0">
                    No disruption rebooking offers match this filter.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="table align-middle small mb-0">
                      <thead>
                        <tr className="text-muted">
                          <th>Passenger</th>
                          <th>PNR</th>
                          <th>Cancelled Flight</th>
                          <th>Alternatives / Accepted</th>
                          <th>Offer Status</th>
                          <th>Expires / Responded</th>
                        </tr>
                      </thead>
                      <tbody>
                        {disruptionData.offers
                          .filter(
                            (o) => disruptionFilter === 'ALL' || o.status === disruptionFilter
                          )
                          .map((o) => {
                            const orig = o.originalFlightSnapshot || {};
                            return (
                              <tr key={o._id}>
                                <td>
                                  <div className="fw-semibold">{o.userId?.name || 'Passenger'}</div>
                                  <div className="text-muted">{o.userId?.email}</div>
                                </td>
                                <td className="font-mono fw-bold">
                                  {o.bookingId?.pnr || '—'}
                                </td>
                                <td>
                                  <div className="fw-semibold">
                                    {orig.airline} {orig.flightNumber}
                                  </div>
                                  <div className="text-muted font-mono">
                                    {orig.source} → {orig.destination}
                                  </div>
                                </td>
                                <td>
                                  {o.status === 'ACCEPTED' && o.acceptedFlightId ? (
                                    <div>
                                      <span className="fw-semibold text-success">
                                        {o.acceptedFlightId.flightNumber}
                                      </span>{' '}
                                      (Seats: {(o.acceptedSeats || []).join(', ')})
                                    </div>
                                  ) : (
                                    <span>
                                      {(o.alternatives || []).length} option(s) • {o.passengerCount}{' '}
                                      {o.travelClass} pax
                                    </span>
                                  )}
                                </td>
                                <td>
                                  <span
                                    className={`badge ${
                                      o.status === 'ACCEPTED'
                                        ? 'bg-success'
                                        : o.status === 'PENDING'
                                        ? 'bg-warning text-dark'
                                        : o.status === 'REJECTED'
                                        ? 'bg-danger'
                                        : 'bg-secondary'
                                    }`}
                                  >
                                    {o.status}
                                  </span>
                                </td>
                                <td className="text-muted">
                                  {o.respondedAt
                                    ? formatDateShort(o.respondedAt)
                                    : formatDateShort(o.expiresAt)}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
