/**
 * Build the standard SkyBook 84-seat aircraft cabin layout for a flight:
 * - Business (Rows 1-3, 2-2 layout: A, C, D, F) = 12 seats
 * - Economy (Rows 4-15, 3-3 layout: A, B, C, D, E, F) = 72 seats
 */
export function buildSeatsForFlight(flightId) {
  const seats = [];

  const businessCols = [
    { col: 'A', seatType: 'window', price: 500 },
    { col: 'C', seatType: 'aisle', price: 0 },
    { col: 'D', seatType: 'aisle', price: 0 },
    { col: 'F', seatType: 'window', price: 500 },
  ];

  for (let row = 1; row <= 3; row += 1) {
    for (const item of businessCols) {
      seats.push({
        flightId,
        seatNo: `${row}${item.col}`,
        row,
        col: item.col,
        seatType: item.seatType,
        class: 'business',
        price: item.price,
        status: 'AVAILABLE',
      });
    }
  }

  const economyCols = [
    { col: 'A', seatType: 'window' },
    { col: 'B', seatType: 'middle' },
    { col: 'C', seatType: 'aisle' },
    { col: 'D', seatType: 'aisle' },
    { col: 'E', seatType: 'middle' },
    { col: 'F', seatType: 'window' },
  ];

  for (let row = 4; row <= 15; row += 1) {
    for (const item of economyCols) {
      let price = 0;
      if (row === 4) {
        price = 600; // Extra-legroom front economy row
      } else if (item.seatType === 'window') {
        price = 300;
      } else if (item.seatType === 'aisle') {
        price = 150;
      }

      seats.push({
        flightId,
        seatNo: `${row}${item.col}`,
        row,
        col: item.col,
        seatType: item.seatType,
        class: 'economy',
        price,
        status: 'AVAILABLE',
      });
    }
  }

  return seats;
}
