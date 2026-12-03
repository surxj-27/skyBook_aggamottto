import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiClient, downloadAuthenticatedPdf, extractErrorMessage } from '../api/client';
import { formatDateShort, formatTime } from '../utils/formatters';

export default function CheckInPage() {
  const [searchParams] = useSearchParams();
  const initialPnr = searchParams.get('pnr') || '';

  const [pnrInput, setPnrInput] = useState(initialPnr);
  const [seatVerify, setSeatVerify] = useState('');
  const [nameVerify, setNameVerify] = useState('');
  const [myConfirmedBookings, setMyConfirmedBookings] = useState([]);
  const [booking, setBooking] = useState(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [error, setError] = useState('');

  const lookupByPnr = useCallback(async (pnrValue) => {
    const cleanPnr = String(pnrValue || '').trim().toUpperCase();
    if (!cleanPnr) return;
    setLoading(true);
    setError('');
    setQrCodeDataUrl('');
    try {
      const res = await apiClient.get(`/bookings/pnr/${cleanPnr}`);
      const found = res.data.booking;
      setBooking(found);
      setSeatVerify(found.selectedSeats?.[0]?.seatNo || '');
      setNameVerify(found.passengerDetails?.[0]?.fullName || '');
      if (found.checkInStatus === 'CHECKED_IN') {
        const checkinRes = await apiClient.post(`/bookings/${found._id}/checkin`, {});
        setQrCodeDataUrl(checkinRes.data.qrCodeDataUrl || '');
      }
    } catch (err) {
      setBooking(null);
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    apiClient
      .get('/bookings/my')
      .then((res) => {
        const confirmed = (res.data.bookings || []).filter(
          (b) => b.bookingStatus === 'CONFIRMED' && b.pnr
        );
        setMyConfirmedBookings(confirmed);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (initialPnr) {
      lookupByPnr(initialPnr);
    }
  }, [initialPnr, lookupByPnr]);

  const handleLookupSubmit = (e) => {
    e.preventDefault();
    lookupByPnr(pnrInput);
  };

  const handleCompleteCheckIn = async (e) => {
    e.preventDefault();
    if (!booking) return;
    setCheckingIn(true);
    setError('');
    try {
      const res = await apiClient.post(`/bookings/${booking._id}/checkin`, {
        seatNo: seatVerify,
        passengerName: nameVerify,
      });
      setBooking(res.data.booking);
      setQrCodeDataUrl(res.data.qrCodeDataUrl);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setCheckingIn(false);
    }
  };

  const handleDownloadBoardingPass = async () => {
    if (!booking) return;
    try {
      await downloadAuthenticatedPdf(
        `/bookings/${booking._id}/boarding-pass`,
        `SkyBook-BoardingPass-${booking.pnr}.pdf`
      );
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const flight = booking?.flight || booking?.flightId;

  return (
    <div className="container py-4" style={{ maxWidth: 880 }}>
      <h3 className="fw-bold mb-1">Web Check-in &amp; Boarding Pass</h3>
      <p className="text-muted small mb-4">
        Verify your booking details and generate your digital QR boarding pass.
      </p>

      {/* PNR Lookup */}
      <div className="sb-card p-3 p-md-4 mb-4">
        <form onSubmit={handleLookupSubmit} className="row g-2 align-items-end">
          <div className="col-md-5">
            <label className="form-label small fw-semibold">Enter 6-Character PNR</label>
            <input
              type="text"
              className="form-control font-mono text-uppercase"
              placeholder="e.g. K7M9PQ"
              value={pnrInput}
              onChange={(e) => setPnrInput(e.target.value.toUpperCase())}
              required
            />
          </div>
          <div className="col-md-3">
            <button type="submit" className="btn btn-primary w-100" disabled={loading}>
              {loading ? 'Looking up...' : 'Find Booking'}
            </button>
          </div>
          {myConfirmedBookings.length > 0 && (
            <div className="col-md-4">
              <label className="form-label small fw-semibold">Or pick from My Trips</label>
              <select
                className="form-select"
                value={pnrInput}
                onChange={(e) => {
                  setPnrInput(e.target.value);
                  if (e.target.value) lookupByPnr(e.target.value);
                }}
              >
                <option value="">Select confirmed trip...</option>
                {myConfirmedBookings.map((b) => (
                  <option key={b._id} value={b.pnr}>
                    {b.pnr} — {b.flight?.source} → {b.flight?.destination}
                  </option>
                ))}
              </select>
            </div>
          )}
        </form>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {booking && flight && (
        <>
          {booking.checkInStatus !== 'CHECKED_IN' ? (
            <div className="sb-card p-4">
              <h5 className="fw-bold mb-3">
                Confirm Passenger &amp; Seat Details ({flight.airline} {flight.flightNumber})
              </h5>
              <form onSubmit={handleCompleteCheckIn} className="row g-3">
                <div className="col-md-6">
                  <label className="form-label small fw-semibold">Primary Passenger Name</label>
                  <input
                    type="text"
                    className="form-control"
                    value={nameVerify}
                    onChange={(e) => setNameVerify(e.target.value)}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label className="form-label small fw-semibold">Assigned Seat Number</label>
                  <input
                    type="text"
                    className="form-control font-mono text-uppercase"
                    value={seatVerify}
                    onChange={(e) => setSeatVerify(e.target.value.toUpperCase())}
                    required
                  />
                </div>
                <div className="col-12">
                  <button
                    type="submit"
                    className="btn btn-success px-4 fw-semibold"
                    disabled={checkingIn}
                  >
                    {checkingIn ? 'Processing Check-in...' : 'Complete Web Check-in'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="sb-boarding-pass shadow-sm">
              <div className="sb-boarding-pass-header d-flex justify-content-between align-items-center">
                <div>
                  <div className="small text-info fw-semibold">SKYBOOK BOARDING PASS</div>
                  <h4 className="fw-bold mb-0">
                    {flight.airline} • {flight.flightNumber}
                  </h4>
                </div>
                <div className="text-end">
                  <div className="small opacity-75">PNR</div>
                  <div className="fs-4 fw-bold font-mono text-info">{booking.pnr}</div>
                </div>
              </div>

              <div className="p-4">
                <div className="row align-items-center g-4">
                  <div className="col-md-8">
                    <div className="d-flex align-items-center gap-3 mb-4">
                      <div>
                        <div className="display-6 fw-bold font-mono">{flight.source}</div>
                        <div className="small text-muted">{formatTime(flight.departureTime)}</div>
                      </div>
                      <i className="bi bi-airplane-fill fs-3 text-primary" />
                      <div>
                        <div className="display-6 fw-bold font-mono">{flight.destination}</div>
                        <div className="small text-muted">{formatTime(flight.arrivalTime)}</div>
                      </div>
                    </div>

                    <div className="row g-3 small">
                      <div className="col-sm-6">
                        <div className="text-muted">PASSENGER(S)</div>
                        <div className="fw-bold">
                          {booking.passengerDetails.map((p) => p.fullName).join(', ')}
                        </div>
                      </div>
                      <div className="col-sm-6">
                        <div className="text-muted">DATE</div>
                        <div className="fw-bold">{formatDateShort(flight.departureTime)}</div>
                      </div>
                      <div className="col-4">
                        <div className="text-muted">SEAT(S)</div>
                        <div className="fw-bold font-mono text-primary fs-6">
                          {booking.selectedSeats.map((s) => s.seatNo).join(', ')}
                        </div>
                      </div>
                      <div className="col-4">
                        <div className="text-muted">GATE</div>
                        <div className="fw-bold font-mono fs-6">
                          {booking.boardingGate || flight.gate || 'A12'}
                        </div>
                      </div>
                      <div className="col-4">
                        <div className="text-muted">TERMINAL</div>
                        <div className="fw-bold font-mono fs-6">{flight.terminal || 'T1'}</div>
                      </div>
                    </div>
                  </div>

                  <div className="col-md-4 text-center border-start-md">
                    {qrCodeDataUrl && (
                      <img
                        src={qrCodeDataUrl}
                        alt="Boarding Pass QR Code"
                        className="img-fluid border rounded p-2 bg-white"
                        style={{ maxWidth: 190 }}
                      />
                    )}
                    <div className="small text-muted mt-2 mb-3">Scan at Boarding Gate</div>
                    <button
                      type="button"
                      className="btn btn-primary w-100"
                      onClick={handleDownloadBoardingPass}
                    >
                      <i className="bi bi-download me-2" /> Download PDF Boarding Pass
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
