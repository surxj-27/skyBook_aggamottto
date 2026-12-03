const TAX_RATE = 0.12; // 12% aviation taxes & airport service fees

/**
 * Compute authoritative server-side fare breakdown for a booking.
 */
export function calculateFareBreakdown({ flight, seats, travelClass }) {
  const unitBaseFare = Number(flight?.fares?.[travelClass] || 0);
  if (!unitBaseFare || unitBaseFare <= 0) {
    throw new Error(`Invalid fare configured for travel class: ${travelClass}`);
  }

  const passengerCount = seats.length;
  const baseFare = Math.round(unitBaseFare * passengerCount);
  const seatCharges = Math.round(seats.reduce((sum, s) => sum + Number(s.price || 0), 0));
  const taxes = Math.round((baseFare + seatCharges) * TAX_RATE);
  const totalFare = baseFare + seatCharges + taxes;

  return {
    baseFare,
    seatCharges,
    taxes,
    totalFare,
  };
}
