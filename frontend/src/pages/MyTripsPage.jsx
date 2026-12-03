import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  apiClient,
  downloadAuthenticatedPdf,
  extractErrorMessage,
  openAuthenticatedPdf,
} from '../api/client';
import { formatDateShort, formatDuration, formatINR, formatTime } from '../utils/formatters';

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

function offerBadgeClass(status) {
  switch (status) {
    case 'PENDING':
      return 'bg-warning text-dark';
    case 'ACCEPTED':
      return 'bg-success';
    case 'REJECTED':
      return 'bg-danger';
    case 'EXPIRED':
    default:
      return 'bg-secondary';
  }
}

function formatFareDiff(diff) {
  const num = Number(diff || 0);
  if (num === 0) return '₹0 (No extra fare)';
  if (num > 0) return `+${formatINR(num)} fare difference`;
  return `-${formatINR(Math.abs(num))} lower fare`;
}

export default function MyTripsPage() {
  const [bookings, setBookings] = useState([]);
  const [offers, setOffers] = useState([]);
  const [tab, setTab] = useState('upcoming');
  const [bookingsLoading, setBookingsLoading] = useState(true);
  const [offersLoading, setOffersLoading] = useState(true);
  const [bookingsError, setBookingsError] = useState('');
  const [offersError, setOffersError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [cancellingId, setCancellingId] = useState(null);
  const [processingOfferKey, setProcessingOfferKey] = useState(null);
  const [boardingPasses, setBoardingPasses] = useState({});
  const [loadingBpId, setLoadingBpId] = useState(null);

  const loadData = useCallback(async () => {
    setBookingsLoading(true);
    setOffersLoading(true);
    setBookingsError('');
    setOffersError('');

    const [bookingsResult, offersResult] = await Promise.allSettled([
      apiClient.get('/bookings/my'),
      apiClient.get('/bookings/rebooking-offers'),
    ]);

    if (bookingsResult.status === 'fulfilled') {
      setBookings(bookingsResult.value.data?.bookings || []);
    } else {
      setBookingsError(extractErrorMessage(bookingsResult.reason, 'Failed to load your bookings.'));
    }
    setBookingsLoading(false);

    if (offersResult.status === 'fulfilled') {
      setOffers(offersResult.value.data?.offers || []);
    } else {
      setOffersError(
        extractErrorMessage(offersResult.reason, 'Failed to load rebooking offers.')
      );
    }
    setOffersLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCancel = async (bookingId) => {
    if (!window.confirm('Are you sure you want to cancel this booking and release its seats?')) {
      return;
    }
    setCancellingId(bookingId);
    setBookingsError('');
    setActionMsg('');
    try {
      await apiClient.post(`/bookings/${bookingId}/cancel`, {
        reason: 'Cancelled by passenger via My Trips',
      });
      setActionMsg('Booking cancelled successfully. Seats released and refund processed.');
      await loadData();
    } catch (err) {
      setBookingsError(extractErrorMessage(err));
    } finally {
      setCancellingId(null);
    }
  };

  const handleAcceptOffer = async (offerId, flightId) => {
    setProcessingOfferKey(`${offerId}:accept:${flightId}`);
    setOffersError('');
    setActionMsg('');
    try {
      const res = await apiClient.post(`/bookings/rebooking-offers/${offerId}/accept`, {
        flightId,
      });
      const updated = res.data.booking;
      setActionMsg(
        `Rebooking confirmed on ${updated.flight?.airline || ''} ${
          updated.flight?.flightNumber || 'alternative flight'
        }! Updated PNR: ${updated.pnr}.`
      );
      await loadData();
    } catch (err) {
      setOffersError(extractErrorMessage(err));
      await loadData();
    } finally {
      setProcessingOfferKey(null);
    }
  };

  const handleRejectOffer = async (offerId) => {
    if (
      !window.confirm(
        'Reject this rebooking offer? Your booking will remain unchanged, and you can cancel it for a full refund.'
      )
    ) {
      return;
    }
    setProcessingOfferKey(`${offerId}:reject`);
    setOffersError('');
    setActionMsg('');
    try {
      const res = await apiClient.post(`/bookings/rebooking-offers/${offerId}/reject`);
      setActionMsg(res.data.nextAction || 'Rebooking offer rejected.');
      await loadData();
    } catch (err) {
      setOffersError(extractErrorMessage(err));
    } finally {
      setProcessingOfferKey(null);
    }
  };

  const handleDownloadTicket = async (booking) => {
    setBookingsError('');
    try {
      await downloadAuthenticatedPdf(
        `/bookings/${booking._id}/eticket`,
        `SkyBook-ETicket-${booking.pnr || booking._id}.pdf`
      );
    } catch (err) {
      setBookingsError(extractErrorMessage(err));
    }
  };

  const handleToggleBoardingPass = async (bookingId) => {
    if (boardingPasses[bookingId]) {
      setBoardingPasses((prev) => {
        const copy = { ...prev };
        delete copy[bookingId];
        return copy;
      });
      return;
    }
    setLoadingBpId(bookingId);
    setBookingsError('');
    try {
      const res = await apiClient.get(`/bookings/${bookingId}/boarding-pass-details`);
      setBoardingPasses((prev) => ({ ...prev, [bookingId]: res.data }));
    } catch (err) {
      setBookingsError(extractErrorMessage(err));
    } finally {
      setLoadingBpId(null);
    }
  };

  const upcomingBookings = bookings.filter((b) => b.tripCategory === 'upcoming');
  const previousBookings = bookings.filter((b) => b.tripCategory !== 'upcoming');
  const filteredBookings = tab === 'upcoming' ? upcomingBookings : previousBookings;

  const pendingOffers = offers.filter((o) => o.status === 'PENDING');
  const pendingOffersCount = pendingOffers.length;

  const renderOfferCard = (offer) => {
    const orig = offer.originalFlightSnapshot || {};
    const isPending = offer.status === 'PENDING';
    const availableAlts = (offer.alternatives || []).filter((a) => a.isAvailable !== false);
    const linkedBooking = offer.bookingId;

    return (
      <div
        key={offer._id}
        className={`sb-card p-3 p-md-4 border-2 ${
          isPending ? 'border-warning' : 'border-light-subtle'
        }`}
      >
        <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 pb-3 mb-3 border-bottom">
          <div>
            <div className="d-flex align-items-center gap-2 flex-wrap mb-1">
              <span className={`badge ${offerBadgeClass(offer.status)}`}>
                Offer: {offer.status}
              </span>
              {linkedBooking?.pnr && (
                <span className="badge bg-primary-subtle text-primary-emphasis font-mono">
                  PNR: {linkedBooking.pnr}
                </span>
              )}
              <span className="badge bg-light text-dark border text-capitalize">
                {offer.travelClass} • {offer.passengerCount} Pax
              </span>
            </div>
            <div className="fw-bold">
              Cancelled Original Flight: {orig.airline} {orig.flightNumber} ({orig.source} →{' '}
              {orig.destination})
            </div>
            <div className="small text-muted">
              Original departure: {formatDateShort(orig.departureTime)} at{' '}
              {formatTime(orig.departureTime)} — Reason: {offer.cancellationReason}
            </div>
          </div>

          <div className="small text-muted text-md-end">
            {isPending ? (
              <>Offer expires: {formatDateShort(offer.expiresAt)}</>
            ) : offer.respondedAt ? (
              <>Responded: {formatDateShort(offer.respondedAt)}</>
            ) : null}
          </div>
        </div>

        {offer.status === 'ACCEPTED' && offer.acceptedFlightId && (
          <div className="alert alert-success py-2 small mb-0 d-flex flex-wrap justify-content-between align-items-center gap-2">
            <div>
              <i className="bi bi-check-circle-fill me-2" />
              <strong>Accepted &amp; Rebooked:</strong> {offer.acceptedFlightId.airline}{' '}
              {offer.acceptedFlightId.flightNumber} ({offer.acceptedFlightId.source} →{' '}
              {offer.acceptedFlightId.destination}) departing{' '}
              {formatDateShort(offer.acceptedFlightId.departureTime)} at{' '}
              {formatTime(offer.acceptedFlightId.departureTime)} • Seat(s):{' '}
              <span className="font-mono fw-bold">{(offer.acceptedSeats || []).join(', ')}</span>
              {linkedBooking?.pnr && (
                <>
                  {' '}
                  • Updated PNR: <span className="font-mono fw-bold">{linkedBooking.pnr}</span>
                </>
              )}
            </div>
            {linkedBooking?._id && (
              <button
                type="button"
                className="btn btn-outline-success btn-sm text-nowrap"
                onClick={() => handleDownloadTicket(linkedBooking)}
              >
                <i className="bi bi-file-earmark-pdf me-1" /> Download Updated E-Ticket
              </button>
            )}
          </div>
        )}

        {offer.status === 'REJECTED' && (
          <div className="alert alert-secondary py-2 small mb-0 d-flex flex-wrap justify-content-between align-items-center gap-2">
            <span>
              You rejected this rebooking offer. Your original booking remains unchanged (not
              silently moved or cancelled). You may cancel it for a full refund.
            </span>
            {linkedBooking?._id && linkedBooking?.bookingStatus === 'CONFIRMED' && (
              <button
                type="button"
                className="btn btn-outline-danger btn-sm text-nowrap"
                disabled={cancellingId === linkedBooking._id}
                onClick={() => handleCancel(linkedBooking._id)}
              >
                {cancellingId === linkedBooking._id ? 'Cancelling...' : 'Cancel for Full Refund'}
              </button>
            )}
          </div>
        )}

        {offer.status === 'EXPIRED' && (
          <div className="alert alert-secondary py-2 small mb-0">
            This rebooking offer has expired. If your booking is still confirmed, you can cancel it
            from Upcoming / Previous trips for a full refund.
          </div>
        )}

        {isPending && (
          <>
            {offer.alternatives?.length === 0 || availableAlts.length === 0 ? (
              <div className="alert alert-light border small mb-3">
                <i className="bi bi-info-circle me-2" />
                No alternative flights with sufficient {offer.travelClass} seats are currently
                available on {orig.source} → {orig.destination}. You can reject this offer or
                cancel your booking for a full refund.
              </div>
            ) : (
              <div className="row g-3 mb-3">
                {offer.alternatives.map((alt) => {
                  const unavailable = alt.isAvailable === false;
                  const isAccepting =
                    processingOfferKey === `${offer._id}:accept:${alt.flightId}`;
                  return (
                    <div className="col-md-4" key={alt.flightId}>
                      <div className="border rounded-3 p-3 h-100 d-flex flex-column justify-content-between bg-light-subtle">
                        <div>
                          <div className="d-flex justify-content-between align-items-center mb-1">
                            <span className="fw-bold small">{alt.airline}</span>
                            <span className="badge bg-dark font-mono">{alt.flightNumber}</span>
                          </div>
                          <div className="small fw-semibold text-primary mb-1 font-mono">
                            {alt.source} → {alt.destination}
                          </div>
                          <div className="small text-muted mb-2">
                            {formatDateShort(alt.departureTime)}
                          </div>
                          <div className="d-flex justify-content-between align-items-center mb-2">
                            <span className="fw-bold font-mono">
                              {formatTime(alt.departureTime)}
                            </span>
                            <span className="small text-muted">
                              {formatDuration(alt.duration)}
                            </span>
                            <span className="fw-bold font-mono">{formatTime(alt.arrivalTime)}</span>
                          </div>
                          <div className="small text-muted mb-2">
                            {alt.stops === 0
                              ? 'Non-stop'
                              : `${alt.stops} stop${alt.stops > 1 ? 's' : ''}`}{' '}
                            • {formatFareDiff(alt.fareDifference)}
                          </div>
                          {typeof alt.availableSeats === 'number' && (
                            <div
                              className={`small fw-semibold mb-2 ${
                                unavailable ? 'text-danger' : 'text-success'
                              }`}
                            >
                              {unavailable
                                ? 'No longer available'
                                : `${alt.availableSeats} ${offer.travelClass} seat(s) available`}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          className="btn btn-success btn-sm w-100 fw-semibold mt-2"
                          disabled={unavailable || Boolean(processingOfferKey)}
                          onClick={() => handleAcceptOffer(offer._id, alt.flightId)}
                        >
                          {isAccepting ? 'Rebooking...' : 'Accept Flight'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="d-flex flex-wrap justify-content-end gap-2">
              {linkedBooking?._id && linkedBooking?.bookingStatus === 'CONFIRMED' && (
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  disabled={cancellingId === linkedBooking._id || Boolean(processingOfferKey)}
                  onClick={() => handleCancel(linkedBooking._id)}
                >
                  {cancellingId === linkedBooking._id
                    ? 'Cancelling...'
                    : 'Cancel Booking for Refund'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-outline-danger btn-sm"
                disabled={Boolean(processingOfferKey)}
                onClick={() => handleRejectOffer(offer._id)}
              >
                {processingOfferKey === `${offer._id}:reject`
                  ? 'Rejecting...'
                  : 'Reject Rebooking Offer'}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="container py-4">
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-4 gap-3">
        <div>
          <h3 className="fw-bold mb-1">My Trips</h3>
          <p className="text-muted small mb-0">
            Manage upcoming flights, respond to flight disruption rebooking offers, download
            e-tickets, or cancel eligible trips.
          </p>
        </div>

        <div className="btn-group flex-wrap" role="tablist" aria-label="My Trips sections">
          <button
            type="button"
            className={`btn ${tab === 'upcoming' ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => setTab('upcoming')}
          >
            Upcoming ({upcomingBookings.length})
          </button>
          <button
            type="button"
            className={`btn ${tab === 'previous' ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => setTab('previous')}
          >
            Previous &amp; Cancelled ({previousBookings.length})
          </button>
          <button
            type="button"
            className={`btn ${tab === 'offers' ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => setTab('offers')}
          >
            Rebooking Offers ({offers.length})
            {pendingOffersCount > 0 && (
              <span className="badge bg-warning text-dark ms-2">{pendingOffersCount}</span>
            )}
          </button>
        </div>
      </div>

      {actionMsg && <div className="alert alert-success">{actionMsg}</div>}
      {bookingsError && <div className="alert alert-danger">{bookingsError}</div>}
      {offersError && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2">
          <span>{offersError}</span>
          <button type="button" className="btn btn-outline-danger btn-sm" onClick={loadData}>
            Retry
          </button>
        </div>
      )}

      {/* Always surface pending rebooking offers prominently even when viewing Upcoming/Cancelled */}
      {tab !== 'offers' && !offersLoading && pendingOffersCount > 0 && (
        <section className="mb-4" aria-label="Pending Rebooking Offers">
          <div className="alert alert-warning d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
            <div>
              <i className="bi bi-exclamation-triangle-fill me-2" />
              <strong>Flight Disruption Notice:</strong> You have {pendingOffersCount} pending
              rebooking offer{pendingOffersCount > 1 ? 's' : ''} requiring your decision.
            </div>
            <button
              type="button"
              className="btn btn-dark btn-sm"
              onClick={() => setTab('offers')}
            >
              View All Rebooking Offers ({offers.length})
            </button>
          </div>
          <div className="d-flex flex-column gap-3">{pendingOffers.map(renderOfferCard)}</div>
        </section>
      )}

      {/* Dedicated Rebooking Offers Tab (independent of Upcoming/Cancelled filters) */}
      {tab === 'offers' ? (
        <section aria-label="Rebooking Offers">
          {offersLoading ? (
            <div className="sb-card p-5 text-center">
              <div className="spinner-border text-primary mb-2" role="status" />
              <div className="text-muted small">Loading rebooking offers...</div>
            </div>
          ) : offers.length === 0 ? (
            <div className="sb-card p-5 text-center">
              <i className="bi bi-shield-check display-5 text-success d-block mb-3" />
              <h5 className="fw-bold">No Rebooking Offers</h5>
              <p className="text-muted small mb-3">
                None of your confirmed flights are currently disrupted. If an airline administrator
                cancels one of your scheduled flights, alternative flight offers will appear here.
              </p>
              <button
                type="button"
                className="btn btn-outline-primary btn-sm"
                onClick={() => setTab('upcoming')}
              >
                Back to Upcoming Trips
              </button>
            </div>
          ) : (
            <div className="d-flex flex-column gap-3">{offers.map(renderOfferCard)}</div>
          )}
        </section>
      ) : bookingsLoading ? (
        <div className="sb-card p-5 text-center">
          <div className="spinner-border text-primary" />
        </div>
      ) : filteredBookings.length === 0 ? (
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
          {filteredBookings.map((booking) => {
            const flight = booking.flight || booking.flightId || {};
            const isConfirmed = booking.bookingStatus === 'CONFIRMED';
            const isDisruptedPending = booking.disruptionStatus === 'FLIGHT_CANCELLED';
            const isDisruptedRejected = booking.disruptionStatus === 'DISRUPTION_REJECTED';
            const isFlightCancelled =
              flight.status === 'cancelled' || isDisruptedPending || isDisruptedRejected;
            const canCheckIn = isConfirmed && !isFlightCancelled;
            const canCancel =
              (isConfirmed || booking.bookingStatus === 'PENDING_PAYMENT') &&
              (isFlightCancelled ||
                (flight.departureTime && new Date(flight.departureTime) > new Date()));

            return (
              <div className="sb-card p-3 p-md-4" key={booking._id}>
                <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 pb-3 mb-3 border-bottom">
                  <div>
                    <div className="d-flex align-items-center gap-2 flex-wrap">
                      {isFlightCancelled && isConfirmed ? (
                        <span className="badge bg-warning text-dark">
                          FLIGHT CANCELLED — {isDisruptedRejected ? 'OFFER REJECTED' : 'ACTION REQUIRED'}
                        </span>
                      ) : (
                        <span className={`badge ${statusBadgeClass(booking.bookingStatus)}`}>
                          {booking.bookingStatus}
                        </span>
                      )}
                      {booking.disruptionStatus === 'REBOOKED' && (
                        <span className="badge bg-primary">REBOOKED</span>
                      )}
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
                    {booking.rebookingHistory?.length > 0 && (
                      <div className="small text-muted mt-1">
                        <i className="bi bi-clock-history me-1" />
                        Original flight preserved:{' '}
                        {booking.rebookingHistory
                          .map(
                            (h) =>
                              `${h.previousAirline} ${h.previousFlightNumber} (PNR ${
                                h.previousPnr
                              }, Seat ${(h.previousSeats || []).join(', ')})`
                          )
                          .join(' → ')}
                      </div>
                    )}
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
                    {isConfirmed && isDisruptedPending && (
                      <button
                        type="button"
                        className="btn btn-warning btn-sm fw-semibold"
                        onClick={() => setTab('offers')}
                      >
                        <i className="bi bi-arrow-repeat me-1" /> View Rebooking Offers
                      </button>
                    )}
                    {isConfirmed && !isFlightCancelled && (
                      <>
                        <button
                          type="button"
                          className="btn btn-outline-primary btn-sm"
                          onClick={() => handleDownloadTicket(booking)}
                        >
                          <i className="bi bi-file-earmark-pdf me-1" /> E-Ticket PDF
                        </button>
                        <button
                          type="button"
                          className="btn btn-light border btn-sm"
                          onClick={() =>
                            openAuthenticatedPdf(`/bookings/${booking._id}/eticket`).catch((err) =>
                              setBookingsError(extractErrorMessage(err))
                            )
                          }
                        >
                          <i className="bi bi-box-arrow-up-right me-1" /> Open PDF
                        </button>
                      </>
                    )}
                    {canCheckIn && (
                      <>
                        {booking.checkInStatus === 'CHECKED_IN' ? (
                          <button
                            type="button"
                            className="btn btn-success btn-sm"
                            disabled={loadingBpId === booking._id}
                            onClick={() => handleToggleBoardingPass(booking._id)}
                          >
                            <i className="bi bi-qr-code me-1" />
                            {loadingBpId === booking._id
                              ? 'Loading...'
                              : boardingPasses[booking._id]
                              ? 'Hide Boarding Pass'
                              : 'Show QR Boarding Pass'}
                          </button>
                        ) : (
                          <Link
                            to={`/check-in?pnr=${booking.pnr}`}
                            className="btn btn-outline-success btn-sm"
                          >
                            <i className="bi bi-qr-code me-1" /> Web Check-in
                          </Link>
                        )}
                      </>
                    )}
                    {canCancel && (
                      <button
                        type="button"
                        className="btn btn-outline-danger btn-sm"
                        disabled={cancellingId === booking._id}
                        onClick={() => handleCancel(booking._id)}
                      >
                        {cancellingId === booking._id
                          ? 'Cancelling...'
                          : isFlightCancelled
                          ? 'Cancel for Full Refund'
                          : 'Cancel Booking'}
                      </button>
                    )}
                  </div>
                </div>

                {boardingPasses[booking._id] && (
                  <div className="mt-3 pt-3 border-top">
                    <div className="row align-items-center g-3 bg-light rounded-3 p-3">
                      <div className="col-md-8 small">
                        <div className="fw-bold text-primary mb-1">
                          <i className="bi bi-qr-code-scan me-1" /> Digital Boarding Pass
                        </div>
                        <div>
                          <strong>Boarding Ref:</strong>{' '}
                          <span className="font-mono">
                            {boardingPasses[booking._id].boardingPassRef}
                          </span>{' '}
                          • <strong>PNR:</strong> <span className="font-mono">{booking.pnr}</span>
                        </div>
                        <div>
                          <strong>Gate:</strong> {booking.boardingGate || flight.gate || 'A12'} •{' '}
                          <strong>Terminal:</strong> {flight.terminal || 'T1'} •{' '}
                          <strong>Seat(s):</strong>{' '}
                          <span className="font-mono">
                            {booking.selectedSeats?.map((s) => s.seatNo).join(', ')}
                          </span>
                        </div>
                        <div className="mt-2 d-flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() =>
                              downloadAuthenticatedPdf(
                                `/bookings/${booking._id}/boarding-pass`,
                                `SkyBook-BoardingPass-${booking.pnr}.pdf`
                              ).catch((err) => setBookingsError(extractErrorMessage(err)))
                            }
                          >
                            <i className="bi bi-download me-1" /> Download Boarding Pass PDF
                          </button>
                          <Link
                            to={`/check-in?pnr=${booking.pnr}`}
                            className="btn btn-outline-secondary btn-sm"
                          >
                            Open Full Check-in View
                          </Link>
                        </div>
                      </div>
                      <div className="col-md-4 text-center">
                        {boardingPasses[booking._id].qrCodeDataUrl && (
                          <img
                            src={boardingPasses[booking._id].qrCodeDataUrl}
                            alt="Boarding Pass QR Code"
                            className="img-fluid border rounded p-1 bg-white"
                            style={{ maxWidth: 130 }}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
