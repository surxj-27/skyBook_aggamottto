import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  apiClient,
  downloadAuthenticatedPdf,
  extractErrorMessage,
  openAuthenticatedPdf,
} from '../api/client';
import { formatDateShort, formatINR, formatTime } from '../utils/formatters';

export default function BookingConfirmationPage() {
  const { bookingId } = useParams();
  const [booking, setBooking] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await apiClient.get(`/bookings/${bookingId}`);
        if (active) setBooking(res.data.booking);
      } catch (err) {
        if (active) setError(extractErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [bookingId]);

  const handleDownloadTicket = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      await downloadAuthenticatedPdf(
        `/bookings/${booking._id}/eticket`,
        `SkyBook-ETicket-${booking.pnr || booking._id}.pdf`
      );
    } catch (err) {
      setDownloadError(extractErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenTicket = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      await openAuthenticatedPdf(`/bookings/${booking._id}/eticket`);
    } catch (err) {
      setDownloadError(extractErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="container py-5 text-center">
        <div className="spinner-border text-primary" />
      </div>
    );
  }

  if (error || !booking) {
    return (
      <div className="container py-5">
        <div className="alert alert-danger">{error || 'Booking not found'}</div>
      </div>
    );
  }

  const flight = booking.flight || booking.flightId;

  return (
    <div className="container py-5" style={{ maxWidth: 820 }}>
      <div className="sb-card p-4 p-md-5">
        <div className="text-center mb-4">
          <div className="text-success display-4 mb-2">
            <i className="bi bi-check-circle-fill" />
          </div>
          <h2 className="fw-bold mb-1">Booking Confirmed!</h2>
          <p className="text-muted mb-3">
            Your payment was verified server-side and your seats are confirmed.
          </p>
          <div className="d-inline-block bg-primary-subtle border border-primary rounded-3 px-4 py-2">
            <div className="small text-primary-emphasis fw-semibold">BOOKING PNR</div>
            <div className="fs-3 fw-bold font-mono text-primary">{booking.pnr}</div>
          </div>
        </div>

        <div className="border rounded-3 p-3 p-md-4 mb-4 bg-light-subtle">
          <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 pb-2 border-bottom">
            <div>
              <div className="fw-bold fs-5">
                {flight.airline} • <span className="font-mono">{flight.flightNumber}</span>
              </div>
              <div className="small text-muted">{formatDateShort(flight.departureTime)}</div>
            </div>
            <span className="badge bg-success fs-6">{booking.bookingStatus}</span>
          </div>

          <div className="row text-center align-items-center mb-3">
            <div className="col-4">
              <div className="fs-3 fw-bold font-mono">{flight.source}</div>
              <div className="small text-muted">{formatTime(flight.departureTime)}</div>
            </div>
            <div className="col-4 text-primary">
              <i className="bi bi-airplane fs-4" />
              <div className="small text-muted text-capitalize">{booking.travelClass}</div>
            </div>
            <div className="col-4">
              <div className="fs-3 fw-bold font-mono">{flight.destination}</div>
              <div className="small text-muted">{formatTime(flight.arrivalTime)}</div>
            </div>
          </div>

          <h6 className="fw-bold small text-uppercase text-muted mt-3">Passengers &amp; Seats</h6>
          <ul className="list-group list-group-flush">
            {booking.passengerDetails.map((p) => (
              <li
                key={p.seatNo}
                className="list-group-item bg-transparent px-0 d-flex justify-content-between"
              >
                <span>
                  {p.fullName} ({p.age}y, {p.gender})
                </span>
                <span className="badge bg-dark font-mono">Seat {p.seatNo}</span>
              </li>
            ))}
          </ul>

          <div className="d-flex justify-content-between fw-bold mt-3 pt-2 border-top">
            <span>Total Paid (Razorpay Verified)</span>
            <span className="text-primary">{formatINR(booking.totalFare)}</span>
          </div>
        </div>

        {downloadError && <div className="alert alert-danger py-2 small">{downloadError}</div>}

        <div className="d-flex flex-wrap justify-content-center gap-2">
          <button
            type="button"
            className="btn btn-primary px-4"
            disabled={downloading}
            onClick={handleDownloadTicket}
          >
            <i className="bi bi-file-earmark-pdf me-2" />
            {downloading ? 'Generating PDF...' : 'Download E-Ticket (PDF)'}
          </button>
          <button
            type="button"
            className="btn btn-outline-primary px-4"
            disabled={downloading}
            onClick={handleOpenTicket}
          >
            <i className="bi bi-box-arrow-up-right me-2" /> Open PDF
          </button>
          <Link to={`/check-in?pnr=${booking.pnr}`} className="btn btn-outline-success px-4">
            <i className="bi bi-qr-code-scan me-2" /> Web Check-in
          </Link>
          <Link to="/my-trips" className="btn btn-light border px-4">
            Go to My Trips
          </Link>
        </div>
      </div>
    </div>
  );
}
