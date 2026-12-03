import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { apiClient, extractErrorMessage } from '../api/client';
import SeatMap from '../components/SeatMap';
import { useAuth } from '../context/AuthContext';
import { formatDateShort, formatDuration, formatINR, formatTime } from '../utils/formatters';

export default function BookingCheckoutPage() {
  const { flightId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const initialClass = searchParams.get('travelClass') === 'business' ? 'business' : 'economy';
  const requestedPassengers = Math.max(Number(searchParams.get('passengers') || 1), 1);

  const [travelClass, setTravelClass] = useState(initialClass);
  const [flight, setFlight] = useState(null);
  const [seats, setSeats] = useState([]);
  const [selectedSeats, setSelectedSeats] = useState([]);
  const [passengers, setPassengers] = useState([]);
  const [contactEmail, setContactEmail] = useState(user?.email || '');
  const [contactPhone, setContactPhone] = useState('');

  const [booking, setBooking] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');
  const [paymentError, setPaymentError] = useState('');

  const loadFlightAndSeats = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [flightRes, seatsRes] = await Promise.all([
        apiClient.get(`/flights/${flightId}`),
        apiClient.get(`/flights/${flightId}/seats`),
      ]);
      setFlight(flightRes.data.flight);
      setSeats(seatsRes.data.seats || []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [flightId]);

  useEffect(() => {
    loadFlightAndSeats();
  }, [loadFlightAndSeats]);

  // Keep passenger form entries aligned with selected seats
  useEffect(() => {
    setPassengers((prev) =>
      selectedSeats.map((seat, idx) => {
        const existing = prev[idx] || {};
        return {
          fullName: existing.fullName || (idx === 0 && user?.name ? user.name : ''),
          age: existing.age || '',
          gender: existing.gender || 'Male',
          seatNo: seat.seatNo,
        };
      })
    );
  }, [selectedSeats, user?.name]);

  // Countdown timer for active 10-minute seat hold
  useEffect(() => {
    if (!booking?.holdExpiresAt) {
      setSecondsLeft(0);
      return undefined;
    }

    const updateTimer = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(booking.holdExpiresAt).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    };

    updateTimer();
    const timer = setInterval(updateTimer, 1000);
    return () => clearInterval(timer);
  }, [booking?.holdExpiresAt]);

  const handleToggleSeat = (seat) => {
    if (booking) return; // Seats are locked during checkout
    setError('');
    const exists = selectedSeats.some((s) => s.seatNo === seat.seatNo);
    if (exists) {
      setSelectedSeats(selectedSeats.filter((s) => s.seatNo !== seat.seatNo));
    } else if (selectedSeats.length < requestedPassengers) {
      setSelectedSeats([...selectedSeats, seat]);
    }
  };

  const handleClassChange = (newClass) => {
    if (booking) return;
    setTravelClass(newClass);
    setSelectedSeats([]);
  };

  const previewBreakdown = useMemo(() => {
    if (!flight || selectedSeats.length === 0) {
      return { baseFare: 0, seatCharges: 0, taxes: 0, totalFare: 0 };
    }
    const unitFare = Number(flight.fares?.[travelClass] || 0);
    const baseFare = Math.round(unitFare * selectedSeats.length);
    const seatCharges = Math.round(
      selectedSeats.reduce((sum, s) => sum + Number(s.price || 0), 0)
    );
    const taxes = Math.round((baseFare + seatCharges) * 0.12);
    return {
      baseFare,
      seatCharges,
      taxes,
      totalFare: baseFare + seatCharges + taxes,
    };
  }, [flight, selectedSeats, travelClass]);

  const handleReserveSeats = async (e) => {
    e.preventDefault();
    setError('');
    setPaymentError('');

    if (selectedSeats.length !== requestedPassengers) {
      setError(`Please select ${requestedPassengers} seat(s) to continue.`);
      return;
    }

    for (let i = 0; i < passengers.length; i += 1) {
      const p = passengers[i];
      if (!p.fullName.trim() || !p.age || Number(p.age) < 1) {
        setError(`Please fill valid details for Passenger ${i + 1} (Seat ${p.seatNo}).`);
        return;
      }
    }

    if (!contactEmail.trim() || !contactPhone.trim()) {
      setError('Contact email and phone number are required.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post('/bookings/reserve', {
        flightId,
        travelClass,
        seatNumbers: selectedSeats.map((s) => s.seatNo),
        passengerDetails: passengers.map((p) => ({
          fullName: p.fullName.trim(),
          age: Number(p.age),
          gender: p.gender,
          seatNo: p.seatNo,
        })),
        contactInfo: {
          email: contactEmail.trim(),
          phone: contactPhone.trim(),
        },
      });
      setBooking(res.data.booking);
      // Refresh seat map so held status is visible
      const seatsRes = await apiClient.get(`/flights/${flightId}/seats`);
      setSeats(seatsRes.data.seats || []);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setError(msg);
      // Revalidate seat map on 409 conflict
      if (err?.response?.status === 409) {
        setSelectedSeats([]);
        await loadFlightAndSeats();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReleaseHold = async () => {
    if (!booking) return;
    setSubmitting(true);
    setError('');
    setPaymentError('');
    try {
      await apiClient.post(`/bookings/${booking._id}/release`);
      setBooking(null);
      setSelectedSeats([]);
      await loadFlightAndSeats();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePayWithRazorpay = async () => {
    if (!booking) return;
    setPaying(true);
    setPaymentError('');

    if (typeof window.Razorpay !== 'function') {
      setPaymentError(
        'Razorpay Checkout script failed to load. Please check your internet connection and reload.'
      );
      setPaying(false);
      return;
    }

    try {
      const orderRes = await apiClient.post('/payments/create-order', {
        bookingId: booking._id,
      });
      const order = orderRes.data.order;

      const options = {
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: 'SkyBook Airlines',
        description: `${flight.airline} ${flight.flightNumber} (${flight.source} → ${flight.destination})`,
        order_id: order.orderId,
        prefill: {
          name: passengers[0]?.fullName || user?.name || '',
          email: contactEmail,
          contact: contactPhone,
        },
        theme: {
          color: '#0B2545',
        },
        handler: async (response) => {
          try {
            await apiClient.post('/payments/verify', {
              bookingId: booking._id,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            });
            navigate(`/confirmation/${booking._id}`);
          } catch (verifyErr) {
            setPaymentError(extractErrorMessage(verifyErr, 'Payment verification failed.'));
            setPaying(false);
          }
        },
        modal: {
          ondismiss: async () => {
            try {
              await apiClient.post('/payments/failure', {
                bookingId: booking._id,
                razorpay_order_id: order.orderId,
                reason: 'Checkout closed before completing payment',
                releaseSeats: false,
              });
            } catch {
              // ignore logging failure
            }
            setPaymentError(
              'Payment was cancelled before completion. Your seats remain temporarily held so you can retry.'
            );
            setPaying(false);
          },
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', async (response) => {
        const desc = response?.error?.description || 'Payment declined by gateway';
        try {
          await apiClient.post('/payments/failure', {
            bookingId: booking._id,
            razorpay_order_id: order.orderId,
            reason: desc,
            releaseSeats: false,
          });
        } catch {
          // ignore
        }
        setPaymentError(`Payment failed: ${desc}. You can retry payment now.`);
        setPaying(false);
      });

      rzp.open();
    } catch (err) {
      setPaymentError(extractErrorMessage(err));
      setPaying(false);
    }
  };

  const handleDevDemoPay = async () => {
    if (!booking || !import.meta.env.DEV) return;
    setPaying(true);
    setPaymentError('');
    try {
      await apiClient.post('/dev/demo-pay', { bookingId: booking._id });
      navigate(`/confirmation/${booking._id}`);
    } catch (err) {
      setPaymentError(extractErrorMessage(err, 'Dev demo payment failed.'));
      setPaying(false);
    }
  };

  if (loading) {
    return (
      <div className="container py-5 text-center">
        <div className="spinner-border text-primary" />
      </div>
    );
  }

  if (!flight) {
    return (
      <div className="container py-5">
        <div className="alert alert-danger">{error || 'Flight not found'}</div>
      </div>
    );
  }

  const activeBreakdown = booking?.fareBreakdown || previewBreakdown;
  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');

  return (
    <div className="container py-4">
      {/* Flight Header */}
      <div className="sb-card p-3 p-md-4 mb-4 d-flex flex-wrap justify-content-between align-items-center gap-3">
        <div>
          <div className="small text-muted fw-semibold">
            {flight.airline} • <span className="font-mono">{flight.flightNumber}</span> •{' '}
            {formatDateShort(flight.departureTime)}
          </div>
          <h4 className="fw-bold mb-0 mt-1">
            {flight.source} ({formatTime(flight.departureTime)}) → {flight.destination} (
            {formatTime(flight.arrivalTime)})
          </h4>
          <div className="small text-muted">
            Duration: {formatDuration(flight.duration)} • Terminal {flight.terminal} •{' '}
            {flight.aircraft}
          </div>
        </div>

        <div className="d-flex align-items-center gap-2">
          <div className="btn-group btn-group-sm">
            {['economy', 'business'].map((cls) => (
              <button
                key={cls}
                type="button"
                disabled={Boolean(booking)}
                className={`btn text-capitalize ${
                  travelClass === cls ? 'btn-primary' : 'btn-outline-secondary'
                }`}
                onClick={() => handleClassChange(cls)}
              >
                {cls} ({formatINR(flight.fares?.[cls])})
              </button>
            ))}
          </div>
          {!booking && (
            <button
              type="button"
              className="btn btn-light border btn-sm"
              onClick={loadFlightAndSeats}
              title="Refresh live seat availability"
            >
              <i className="bi bi-arrow-clockwise" />
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {booking && (
        <div className="alert alert-info d-flex flex-wrap justify-content-between align-items-center gap-2">
          <div>
            <i className="bi bi-clock-history me-2" />
            <strong>Seats Locked:</strong>{' '}
            {booking.selectedSeats.map((s) => s.seatNo).join(', ')}. Complete payment before the hold
            expires.
          </div>
          <span className="badge bg-dark fs-6 font-mono">
            Hold Timer: {mins}:{secs}
          </span>
        </div>
      )}

      <div className="row g-4">
        {/* Left: Interactive Seat Map */}
        <div className="col-lg-5">
          <div className="sb-card p-3 p-md-4 h-100">
            <div className="d-flex justify-content-between align-items-center mb-3">
              <h5 className="fw-bold mb-0">1. Select {requestedPassengers} Seat(s)</h5>
              <span className="badge bg-primary-subtle text-primary-emphasis">
                {selectedSeats.length}/{requestedPassengers} Selected
              </span>
            </div>
            <SeatMap
              seats={seats}
              selectedSeatNos={selectedSeats.map((s) => s.seatNo)}
              onToggleSeat={handleToggleSeat}
              travelClass={travelClass}
              maxSelectable={requestedPassengers}
              disabled={Boolean(booking)}
            />
          </div>
        </div>

        {/* Right: Passenger Details + Fare Breakdown + Razorpay Checkout */}
        <div className="col-lg-7">
          <form onSubmit={handleReserveSeats}>
            <div className="sb-card p-3 p-md-4 mb-4">
              <h5 className="fw-bold mb-3">2. Passenger &amp; Contact Information</h5>

              <div className="row g-3 mb-4">
                <div className="col-md-6">
                  <label htmlFor="contact-email" className="form-label small fw-semibold">
                    Contact Email
                  </label>
                  <input
                    id="contact-email"
                    type="email"
                    className="form-control"
                    value={contactEmail}
                    disabled={Boolean(booking)}
                    onChange={(e) => setContactEmail(e.target.value)}
                    required
                  />
                </div>
                <div className="col-md-6">
                  <label htmlFor="contact-phone" className="form-label small fw-semibold">
                    Contact Phone
                  </label>
                  <input
                    id="contact-phone"
                    type="tel"
                    className="form-control"
                    placeholder="+91 9876543210"
                    value={contactPhone}
                    disabled={Boolean(booking)}
                    onChange={(e) => setContactPhone(e.target.value)}
                    required
                  />
                </div>
              </div>

              {passengers.length === 0 ? (
                <div className="text-muted small border rounded p-3 bg-light">
                  Select {requestedPassengers} seat(s) from the cabin map to enter passenger details.
                </div>
              ) : (
                passengers.map((pax, idx) => (
                  <div className="border rounded p-3 mb-3 bg-light-subtle" key={pax.seatNo}>
                    <div className="d-flex justify-content-between align-items-center mb-2">
                      <span className="fw-semibold small">Passenger {idx + 1}</span>
                      <span className="badge bg-primary font-mono">Seat {pax.seatNo}</span>
                    </div>
                    <div className="row g-2">
                      <div className="col-md-6">
                        <input
                          id={`pax-name-${idx}`}
                          aria-label={`Passenger ${idx + 1} Full Name`}
                          type="text"
                          className="form-control form-control-sm"
                          placeholder="Full Name (as per Govt ID)"
                          value={pax.fullName}
                          disabled={Boolean(booking)}
                          onChange={(e) => {
                            const next = [...passengers];
                            next[idx].fullName = e.target.value;
                            setPassengers(next);
                          }}
                          required
                        />
                      </div>
                      <div className="col-6 col-md-3">
                        <input
                          id={`pax-age-${idx}`}
                          aria-label={`Passenger ${idx + 1} Age`}
                          type="number"
                          className="form-control form-control-sm"
                          placeholder="Age"
                          min={1}
                          max={120}
                          value={pax.age}
                          disabled={Boolean(booking)}
                          onChange={(e) => {
                            const next = [...passengers];
                            next[idx].age = e.target.value;
                            setPassengers(next);
                          }}
                          required
                        />
                      </div>
                      <div className="col-6 col-md-3">
                        <select
                          id={`pax-gender-${idx}`}
                          aria-label={`Passenger ${idx + 1} Gender`}
                          className="form-select form-select-sm"
                          value={pax.gender}
                          disabled={Boolean(booking)}
                          onChange={(e) => {
                            const next = [...passengers];
                            next[idx].gender = e.target.value;
                            setPassengers(next);
                          }}
                        >
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Fare Summary & Actions */}
            <div className="sb-card p-3 p-md-4">
              <h5 className="fw-bold mb-3">3. Fare Breakdown &amp; Payment</h5>
              <div className="d-flex justify-content-between small mb-2">
                <span className="text-muted">
                  Base Fare ({selectedSeats.length || 0} × {formatINR(flight.fares?.[travelClass])})
                </span>
                <span>{formatINR(activeBreakdown.baseFare)}</span>
              </div>
              <div className="d-flex justify-content-between small mb-2">
                <span className="text-muted">Seat Selection Charges</span>
                <span>{formatINR(activeBreakdown.seatCharges)}</span>
              </div>
              <div className="d-flex justify-content-between small mb-3 pb-3 border-bottom">
                <span className="text-muted">Aviation Taxes &amp; Airport Fees (12%)</span>
                <span>{formatINR(activeBreakdown.taxes)}</span>
              </div>
              <div className="d-flex justify-content-between align-items-center fs-5 fw-bold mb-4">
                <span>Total Payable</span>
                <span className="text-primary">{formatINR(activeBreakdown.totalFare)}</span>
              </div>

              {paymentError && (
                <div className="alert alert-warning py-2 small mb-3" role="alert">
                  <i className="bi bi-exclamation-triangle-fill me-2" />
                  {paymentError}
                </div>
              )}

              {!booking ? (
                <button
                  type="submit"
                  className="btn btn-primary btn-lg w-100 fw-semibold"
                  disabled={submitting || selectedSeats.length !== requestedPassengers}
                >
                  {submitting
                    ? 'Reserving Seats Atomically...'
                    : 'Lock Seats & Proceed to Payment'}
                </button>
              ) : (
                <div className="d-flex flex-column gap-3">
                  <div className="d-flex flex-column flex-sm-row gap-2">
                    <button
                      type="button"
                      className="btn btn-success btn-lg flex-grow-1 fw-semibold text-nowrap"
                      disabled={paying || secondsLeft === 0}
                      onClick={handlePayWithRazorpay}
                    >
                      <i className="bi bi-shield-lock me-2" />
                      {paying
                        ? 'Opening Razorpay...'
                        : paymentError
                        ? `Retry Payment (${formatINR(activeBreakdown.totalFare)})`
                        : `Pay ${formatINR(activeBreakdown.totalFare)} with Razorpay`}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline-danger flex-shrink-0 text-nowrap"
                      disabled={paying || submitting}
                      onClick={handleReleaseHold}
                    >
                      Change Seats
                    </button>
                  </div>

                  {import.meta.env.DEV && (
                    <div className="border border-warning-subtle bg-warning-subtle rounded-3 p-3">
                      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
                        <div className="small text-warning-emphasis">
                          <span className="badge bg-warning text-dark me-2">DEV DEMO ONLY</span>
                          Simulate a verified payment locally without Razorpay keys (disabled in
                          production).
                        </div>
                        <button
                          type="button"
                          className="btn btn-warning btn-sm fw-semibold text-nowrap"
                          disabled={paying || secondsLeft === 0}
                          onClick={handleDevDemoPay}
                        >
                          Simulate Demo Payment ({formatINR(activeBreakdown.totalFare)})
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
