import { useCallback, useEffect, useState } from 'react';
import { apiClient, extractErrorMessage } from '../api/client';
import { formatDateShort, formatINR, formatTime } from '../utils/formatters';

export default function AdminDashboardPage() {
  const [tab, setTab] = useState('analytics');
  const [analytics, setAnalytics] = useState(null);
  const [flights, setFlights] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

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

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [analyticsRes, flightsRes, bookingsRes] = await Promise.all([
        apiClient.get('/admin/analytics'),
        apiClient.get('/admin/flights'),
        apiClient.get('/admin/bookings'),
      ]);
      setAnalytics(analyticsRes.data.analytics);
      setFlights(flightsRes.data.flights || []);
      setBookings(bookingsRes.data.bookings || []);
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

  const handleCancelFlight = async (flightId, flightNo) => {
    if (
      !window.confirm(
        `Cancel flight ${flightNo}? All active bookings on this flight will be cancelled and refunded.`
      )
    ) {
      return;
    }
    setError('');
    setSuccessMsg('');
    try {
      const res = await apiClient.patch(`/admin/flights/${flightId}/cancel`);
      setSuccessMsg(
        `Flight ${flightNo} cancelled. Affected bookings updated: ${res.data.affectedBookings}.`
      );
      await loadAll();
    } catch (err) {
      setError(extractErrorMessage(err));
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

        <div className="btn-group">
          {[
            { id: 'analytics', label: 'Analytics & Revenue' },
            { id: 'flights', label: `Flights (${flights.length})` },
            { id: 'bookings', label: `Bookings (${bookings.length})` },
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
                      {flights.map((f) => (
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
                                  onClick={() => handleCancelFlight(f._id, f.flightNumber)}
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
        </>
      )}
    </div>
  );
}
