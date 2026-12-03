import { formatINR } from '../utils/formatters';

export default function SeatMap({
  seats,
  selectedSeatNos,
  onToggleSeat,
  travelClass,
  maxSelectable,
  disabled = false,
}) {
  // Group seats by row
  const rowsMap = new Map();
  for (const seat of seats) {
    if (!rowsMap.has(seat.row)) rowsMap.set(seat.row, []);
    rowsMap.get(seat.row).push(seat);
  }
  const sortedRows = Array.from(rowsMap.entries()).sort((a, b) => a[0] - b[0]);

  const renderSeatButton = (seat) => {
    const isSelected = selectedSeatNos.includes(seat.seatNo);
    const isWrongClass = seat.class !== travelClass;
    const isBooked = seat.status === 'BOOKED';
    const isHeld = seat.status === 'HELD';
    const isUnavailable = isBooked || isHeld;
    const limitReached = !isSelected && selectedSeatNos.length >= maxSelectable;

    let statusClass = 'available';
    if (isSelected) statusClass = 'selected';
    else if (isBooked) statusClass = 'booked';
    else if (isHeld) statusClass = 'held';

    const classModifier = seat.class === 'business' ? 'business' : '';
    const wrongClassModifier = isWrongClass ? 'wrong-class' : '';

    return (
      <button
        key={seat.seatNo}
        type="button"
        disabled={disabled || isUnavailable || isWrongClass || limitReached}
        onClick={() => onToggleSeat(seat)}
        className={`sb-seat-btn ${statusClass} ${classModifier} ${wrongClassModifier}`}
        title={`Seat ${seat.seatNo} (${seat.class.toUpperCase()} • ${seat.seatType}) — ${
          isBooked
            ? 'Booked'
            : isHeld
            ? 'Temporarily Held'
            : seat.price > 0
            ? `+${formatINR(seat.price)}`
            : 'Free'
        }`}
      >
        <span>{seat.seatNo}</span>
        {!isUnavailable && !isWrongClass && (
          <span style={{ fontSize: '0.58rem', opacity: 0.85 }}>
            {seat.price > 0 ? `+₹${seat.price}` : 'Free'}
          </span>
        )}
      </button>
    );
  };

  return (
    <div>
      {/* Legend */}
      <div className="d-flex flex-wrap justify-content-center gap-3 mb-3 small">
        <span className="d-inline-flex align-items-center gap-1">
          <span className="sb-seat-btn available" style={{ width: 20, height: 20, cursor: 'default' }} />
          Available
        </span>
        <span className="d-inline-flex align-items-center gap-1">
          <span className="sb-seat-btn selected" style={{ width: 20, height: 20, cursor: 'default' }} />
          Selected
        </span>
        <span className="d-inline-flex align-items-center gap-1">
          <span className="sb-seat-btn held" style={{ width: 20, height: 20, cursor: 'default' }} />
          Held (10m)
        </span>
        <span className="d-inline-flex align-items-center gap-1">
          <span className="sb-seat-btn booked" style={{ width: 20, height: 20, cursor: 'default' }} />
          Booked
        </span>
      </div>

      <div className="sb-cabin-fuselage">
        <div className="text-center text-muted small fw-semibold mb-3">
          <i className="bi bi-compass me-1" /> FRONT OF AIRCRAFT
        </div>

        {sortedRows.map(([rowNum, rowSeats]) => {
          const isBusiness = rowSeats[0]?.class === 'business';
          const leftSeats = rowSeats.filter((s) => ['A', 'B', 'C'].includes(s.col));
          const rightSeats = rowSeats.filter((s) => ['D', 'E', 'F'].includes(s.col));

          return (
            <div key={rowNum}>
              {rowNum === 1 && (
                <div className="text-center small fw-bold text-warning-emphasis mb-2">
                  Business Class (2-2)
                </div>
              )}
              {rowNum === 4 && (
                <div className="text-center small fw-bold text-primary mt-3 mb-2 border-top pt-2">
                  Economy Class (3-3) — Row 4 Extra Legroom
                </div>
              )}

              <div className="d-flex align-items-center justify-content-center gap-1 mb-2">
                <div className={`d-flex gap-1 ${isBusiness ? 'me-2' : ''}`}>
                  {leftSeats.map(renderSeatButton)}
                </div>
                <div className="sb-seat-aisle">{rowNum}</div>
                <div className={`d-flex gap-1 ${isBusiness ? 'ms-2' : ''}`}>
                  {rightSeats.map(renderSeatButton)}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
