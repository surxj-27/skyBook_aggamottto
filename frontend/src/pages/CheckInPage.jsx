import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  apiClient,
  downloadAuthenticatedPdf,
  extractErrorMessage,
  openAuthenticatedPdf,
} from '../api/client';
import { formatDateShort, formatTime } from '../utils/formatters';

function getClientEligibilityError(booking, flight) {
  if (!booking) return null;
  if (booking.bookingStatus === 'CANCELLED') {
    return 'This booking is cancelled and is not eligible for web check-in.';
  }
  if (booking.bookingStatus !== 'CONFIRMED') {
    return 'Only confirmed paid bookings are eligible for web check-in.';
  }
  if (!flight || flight.status === 'cancelled') {
    return 'This flight has been cancelled. Accept a rebooking offer or request a refund in My Trips.';
  }
  if (
    booking.disruptionStatus === 'FLIGHT_CANCELLED' ||
    booking.disruptionStatus === 'DISRUPTION_REJECTED'
  ) {
    return 'This booking has an unresolved flight disruption. Please respond to your rebooking offer in My Trips.';
  }
  const nowMs = Date.now();
  const depMs = new Date(flight.departureTime).getTime();
  if (nowMs >= depMs - 45 * 60 * 1000) {
    return 'Web check-in is closed (within 45 minutes of departure or flight already departed).';
  }
  if (nowMs < depMs - 48 * 60 * 60 * 1000) {
    return 'Web check-in opens 48 hours before scheduled flight departure.';
  }
  return null;
}

export default function CheckInPage() {
  const [searchParams] = useSearchParams();
  const initialPnr = searchParams.get('pnr') || '';

  const [pnrInput, setPnrInput] = useState(initialPnr);
  const [seatVerify, setSeatVerify] = useState('');
  const [nameVerify, setNameVerify] = useState('');
  const [myConfirmedBookings, setMyConfirmedBookings] = useState([]);
  const [booking, setBooking] = useState(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [qrPayload, setQrPayload] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const [verifyingQr, setVerifyingQr] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [error, setError] = useState('');

  const lookupByPnr = useCallback(async (pnrValue) => {
    const cleanPnr = String(pnrValue || '').trim().toUpperCase();
    if (!cleanPnr) return;
    setLoading(true);
    setError('');
    setQrCodeDataUrl('');
    setQrPayload('');
    setVerifyResult(null);
    try {
      const res = await apiClient.get(`/bookings/pnr/${cleanPnr}`);
      const found = res.data.booking;
      setBooking(found);
      setSeatVerify(found.selectedSeats?.[0]?.seatNo || '');
      setNameVerify(found.passengerDetails?.[0]?.fullName || '');

      if (found.checkInStatus === 'CHECKED_IN' && found.bookingStatus === 'CONFIRMED') {
        const bpRes = await apiClient.get(`/bookings/${found._id}/boarding-pass-details`);
        setBooking(bpRes.data.booking);
        setQrCodeDataUrl(bpRes.data.qrCodeDataUrl || '');
        setQrPayload(bpRes.data.qrPayload || '');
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
    setVerifyResult(null);
    try {
      const res = await apiClient.post(`/bookings/${booking._id}/checkin`, {
        seatNo: seatVerify,
        passengerName: nameVerify,
      });
      setBooking(res.data.booking);
      setQrCodeDataUrl(res.data.qrCodeDataUrl);
      setQrPayload(res.data.qrPayload || '');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setCheckingIn(false);
    }
  };

  const handleVerifyQr = async () => {
    if (!qrPayload) return;
    setVerifyingQr(true);
    setError('');
    try {
      const res = await apiClient.post('/bookings/boarding-pass/verify', {
        qrData: qrPayload,
      });
      setVerifyResult(res.data);
    } catch (err) {
      setVerifyResult({ valid: false, error: extractErrorMessage(err) });
    } finally {
      setVerifyingQr(false);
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

  const handleOpenBoardingPass = async () => {
    if (!booking) return;
    try {
      await openAuthenticatedPdf(`/bookings/${booking._id}/boarding-pass`);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const flight = booking?.flight || booking?.flightId;
  const eligibilityError = getClientEligibilityError(booking, flight);

  return (
    <div className="container py-4" style={{ maxWidth: 880 }}>
      <h3 className="fw-bold mb-1">Web Check-in &amp; Boarding Pass</h3>
      <p className="text-muted small mb-4">
        Verify your booking details within 48 hours of departure to generate your unique QR
        boarding pass.
      </p>

      {/* PNR Lookup */}
      <div className="sb-card p-3 p-md-4 mb-4">
        <form onSubmit={handleLookupSubmit} className="row g-2 align-items-end">
          <div className="col-md-5">
            <label htmlFor="checkin-pnr" className="form-label small fw-semibold">
              Enter 6-Character PNR
            </label>
            <input
              id="checkin-pnr"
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
              <label htmlFor="checkin-trip-select" className="form-label small fw-semibold">
                Or pick from My Trips
              </label>
              <select
                id="checkin-trip-select"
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
          {eligibilityError ? (
            <div className="alert alert-warning">
              <h6 className="fw-bold mb-1">
                <i className="bi bi-exclamation-triangle-fill me-2" />
                Not Eligible for Check-in
              </h6>
              <p className="mb-0 small">{eligibilityError}</p>
            </div>
          ) : booking.checkInStatus !== 'CHECKED_IN' ? (
            <div className="sb-card p-4">
              <h5 className="fw-bold mb-3">
                Confirm Passenger &amp; Seat Details ({flight.airline} {flight.flightNumber})
              </h5>
              <form onSubmit={handleCompleteCheckIn} className="row g-3">
                <div className="col-md-6">
                  <label htmlFor="checkin-name" className="form-label small fw-semibold">
                    Primary Passenger Name
                  </label>
                  <input
                    id="checkin-name"
                    type="text"
                    className="form-control"
                    value={nameVerify}
                    onChange={(e) => setNameVerify(e.target.value)}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="checkin-seat" className="form-label small fw-semibold">
                    Assigned Seat Number
                  </label>
                  <input
                    id="checkin-seat"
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
                  {booking.boardingPassRef && (
                    <div className="small opacity-75 font-mono">REF: {booking.boardingPassRef}</div>
                  )}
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
                    <div className="small text-muted mt-2 mb-3">
                      Encrypted Verification Reference
                    </div>
                    <div className="d-grid gap-2">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleDownloadBoardingPass}
                      >
                        <i className="bi bi-download me-1" /> Download PDF Boarding Pass
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline-primary btn-sm"
                        onClick={handleOpenBoardingPass}
                      >
                        <i className="bi bi-box-arrow-up-right me-1" /> Open PDF
                      </button>
                      {qrPayload && (
                        <button
                          type="button"
                          className="btn btn-outline-success btn-sm"
                          disabled={verifyingQr}
                          onClick={handleVerifyQr}
                        >
                          <i className="bi bi-shield-check me-1" />
                          {verifyingQr ? 'Verifying QR...' : 'Verify QR Status'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {verifyResult && (
                  <div
                    className={`alert mt-3 mb-0 small ${
                      verifyResult.valid ? 'alert-success' : 'alert-danger'
                    }`}
                  >
                    {verifyResult.valid ? (
                      <>
                        <i className="bi bi-patch-check-fill me-2" />
                        <strong>QR Verified:</strong> {verifyResult.boardingPassRef} • Status:{' '}
                        {verifyResult.checkInStatus} • Flight {verifyResult.flightNumber} (
                        {verifyResult.route}) • Seat(s): {(verifyResult.seats || []).join(', ')}
                      </>
                    ) : (
                      <>
                        <i className="bi bi-x-circle-fill me-2" />
                        Verification failed: {verifyResult.error || 'Invalid boarding pass'}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
