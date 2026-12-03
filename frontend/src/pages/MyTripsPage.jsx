import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient, downloadAuthenticatedPdf, extractErrorMessage } from '../api/client';
import { formatDateShort, formatINR, formatTime } from '../utils/formatters';

function statusBadgeClass(status) {
  switch (status) {
    case 'CONFIRMED':
      return 'bg-success';
    case 'CANCELLED':
      return 'bg-danger';
    case 'PENDING_PAYMENT':
      return 'bg-warning text-dark';
    case 'PAYMENT_FAILED':
    case 'EXPIRED':
      return 'bg-secondary';
    default:
      return 'bg-dark';
  }
}

export default function MyTripsPage() {
  const [bookings, setBookings] = useState([]);
  const [tab, setTab] = useState('upcoming');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [cancellingId, setCancellingId] = useState(null);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.get('/bookings/my');
      setBookings(res.data.bookings || []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBookings();
  }, [loadBookings]);

  const handleCancel = async (bookingId) => {
    if (!window.confirm('Are you sure you want to cancel this booking and release its seats?')) {
      return;
    }
    setCancellingId(bookingId);
    setError('');
    setActionMsg('');
    try {
      await apiClient.post(`/bookings/${bookingId}/cancel`, {
        reason: 'Cancelled by passenger via My Trips',
      });
      setActionMsg('Booking cancelled successfully. Seats released and refund processed.');
      await loadBookings();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setCancellingId(null);
    }
  };

  const handleDownloadTicket = async (booking) => {
    try {
      await downloadAuthenticatedPdf(
        `/bookings/${booking._id}/eticket`,
        `SkyBook-ETicket-${booking.pnr || booking._id}.pdf`
      );
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const filtered = bookings.filter((b) =>
    tab === 'upcoming' ? b.tripCategory === 'upcoming' : b.tripCategory !== 'upcoming'
  );

  return (
    <div className="container py-4">
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-4 gap-3">
        <div>
          <h3 className="fw-bold mb-1">My Trips</h3>
          <p className="text-muted small mb-0">
            Manage your upcoming flights, download e-tickets, check in, or cancel eligible trips.
          </p>
        </div>

        <div className="btn-group">
          <button
            type="button"
            className={`btn ${tab === 'upcoming' ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => setTab('upcoming')}
          >
            Upcoming ({bookings.filter((b) => b.tripCategory === 'upcoming').length})
          </button>
          <button
            type="button"
            className={`btn ${tab === 'previous' ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => setTab('previous')}
          >
            Previous &amp; Cancelled ({bookings.filter((b) => b.tripCategory !== 'upcoming').length})
          </button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {actionMsg && <div className="alert alert-success">{actionMsg}</div>}

      {loading ? (
        <div className="sb-card p-5 text-center">
          <div className="spinner-border text-primary" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="sb-card p-5 text-center">
          <i className="bi bi-suitcase2 display-5 text-muted d-block mb-3" />
          <h5 className="fw-bold">No {tab} trips found</h5>
          <p className="text-muted small mb-3">Ready for your next journey?</p>
          <Link to="/" className="btn btn-primary btn-sm">
            Search Flights
          </Link>
        </div>
      ) : (
        <div className="d-flex flex-column gap-3">
          {filtered.map((booking) => {
            const flight = booking.flight || booking.flightId || {};
            const isConfirmed = booking.bookingStatus === 'CONFIRMED';
            const canCancel =
              (isConfirmed || booking.bookingStatus === 'PENDING_PAYMENT') &&
              flight.departureTime &&
              new Date(flight.departureTime) > new Date();

            return (
              <div className="sb-card p-3 p-md-4" key={booking._id}>
                <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 pb-3 mb-3 border-bottom">
                  <div>
                    <div className="d-flex align-items-center gap-2 flex-wrap">
                      <span className={`badge ${statusBadgeClass(booking.bookingStatus)}`}>
                        {booking.bookingStatus}
                      </span>
                      {booking.pnr && (
                        <span className="badge bg-primary-subtle text-primary-emphasis font-mono">
                          PNR: {booking.pnr}
                        </span>
                      )}
                      {booking.checkInStatus === 'CHECKED_IN' && (
                        <span className="badge bg-info text-dark">CHECKED IN</span>
                      )}
                      {booking.refundStatus !== 'NONE' && (
                        <span className="badge bg-warning-subtle text-warning-emphasis">
                          Refund: {booking.refundStatus} ({formatINR(booking.refundAmount)})
                        </span>
                      )}
                    </div>
                    <div className="fw-bold fs-5 mt-2">
                      {flight.source} → {flight.destination}{' '}
                      <span className="text-muted fs-6 fw-normal">
                        ({flight.airline} {flight.flightNumber})
                      </span>
                    </div>
                    <div className="small text-muted">
                      {formatDateShort(flight.departureTime)} • Departs{' '}
                      {formatTime(flight.departureTime)} — Arrives {formatTime(flight.arrivalTime)}
                    </div>
                  </div>

                  <div className="text-md-end">
                    <div className="fs-5 fw-bold text-primary">{formatINR(booking.totalFare)}</div>
                    <div className="small text-muted text-capitalize">
                      {booking.travelClass} • Seats:{' '}
                      {booking.selectedSeats?.map((s) => s.seatNo).join(', ')}
                    </div>
                  </div>
                </div>

                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
                  <div className="small text-muted">
                    Passengers:{' '}
                    {booking.passengerDetails?.map((p) => `${p.fullName} (${p.seatNo})`).join(', ')}
                  </div>

                  <div className="d-flex flex-wrap gap-2">
                    {isConfirmed && (
                      <>
                        <button
                          type="button"
                          className="btn btn-outline-primary btn-sm"
                          onClick={() => handleDownloadTicket(booking)}
                        >
                          <i className="bi bi-file-earmark-pdf me-1" /> E-Ticket PDF
                        </button>
                        <Link
                          to={`/check-in?pnr=${booking.pnr}`}
                          className="btn btn-outline-success btn-sm"
                        >
                          <i className="bi bi-qr-code me-1" />
                          {booking.checkInStatus === 'CHECKED_IN'
                            ? 'View Boarding Pass'
                            : 'Web Check-in'}
                        </Link>
                      </>
                    )}
                    {canCancel && (
                      <button
                        type="button"
                        className="btn btn-outline-danger btn-sm"
                        disabled={cancellingId === booking._id}
                        onClick={() => handleCancel(booking._id)}
                      >
                        {cancellingId === booking._id ? 'Cancelling...' : 'Cancel Booking'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
