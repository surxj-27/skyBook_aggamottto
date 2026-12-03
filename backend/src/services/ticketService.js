import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { getAirportByCode } from '../data/airports.js';
import { AppError } from '../utils/errors.js';

function formatDateTime(dateValue) {
  const d = new Date(dateValue);
  return d.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${m}m`;
}

/**
 * Build a QR payload containing ONLY a secure verification reference (no passenger PII).
 */
export function buildSecureQrPayload(booking) {
  return JSON.stringify({
    v: 1,
    ref: booking.boardingPassRef,
    token: booking.qrVerificationToken,
  });
}

function streamPdfToResponse(doc, res, fileName) {
  return new Promise((resolve, reject) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'no-store');

    res.on('finish', resolve);
    res.on('error', reject);
    doc.on('error', reject);

    doc.pipe(res);
    doc.end();
  });
}

/**
 * Stream a downloadable PDF E-Ticket (FR-08).
 */
export async function streamETicketPdf({ res, booking, flight }) {
  if (!flight) {
    throw new AppError('Flight record associated with this booking was not found', 404, 'FLIGHT_NOT_FOUND');
  }

  const srcAirport = getAirportByCode(flight.source);
  const dstAirport = getAirportByCode(flight.destination);

  const doc = new PDFDocument({ size: 'A4', margin: 45 });
  const fileName = `SkyBook-ETicket-${booking.pnr || booking._id}.pdf`;

  // Header Banner
  doc.rect(0, 0, doc.page.width, 95).fill('#0B2545');
  doc.fillColor('#FFFFFF').fontSize(24).font('Helvetica-Bold').text('SkyBook', 45, 28);
  doc
    .fillColor('#8DA9C4')
    .fontSize(10)
    .font('Helvetica')
    .text('Electronic Ticket & Itinerary Receipt', 45, 58);

  // PNR Box
  doc.roundedRect(390, 24, 160, 48, 6).fill('#134074');
  doc.fillColor('#8DA9C4').fontSize(9).text('BOOKING PNR', 402, 32);
  doc
    .fillColor('#38BDF8')
    .fontSize(18)
    .font('Helvetica-Bold')
    .text(booking.pnr || 'PENDING', 402, 46);

  // Status Row
  let y = 118;
  doc
    .fillColor('#0B2545')
    .fontSize(13)
    .font('Helvetica-Bold')
    .text(`Booking Status: ${booking.bookingStatus}`, 45, y);
  doc
    .fillColor('#475569')
    .fontSize(10)
    .font('Helvetica')
    .text(`Booked On: ${formatDateTime(booking.createdAt)}`, 340, y + 2, {
      width: 210,
      align: 'right',
    });

  // Flight Card
  y += 28;
  doc.roundedRect(45, y, 505, 122, 8).lineWidth(1).strokeColor('#CBD5E1').stroke();
  doc
    .fillColor('#0B2545')
    .fontSize(13)
    .font('Helvetica-Bold')
    .text(`${flight.airline}  •  ${flight.flightNumber}`, 62, y + 16);
  doc
    .fillColor('#64748B')
    .fontSize(10)
    .font('Helvetica')
    .text(
      `Class: ${String(booking.travelClass || 'economy').toUpperCase()}  |  Aircraft: ${
        flight.aircraft || 'A320neo'
      }  |  Stops: ${flight.stops === 0 ? 'Non-stop' : `${flight.stops} stop`}`,
      62,
      y + 34
    );

  // Departure & Arrival Columns
  doc
    .fillColor('#0F172A')
    .fontSize(20)
    .font('Helvetica-Bold')
    .text(flight.source, 62, y + 58)
    .text(flight.destination, 380, y + 58);

  doc
    .fillColor('#0284C7')
    .fontSize(11)
    .font('Helvetica-Bold')
    .text(`-->  ${formatDuration(flight.duration)}  -->`, 215, y + 64);

  doc
    .fillColor('#334155')
    .fontSize(9.5)
    .font('Helvetica')
    .text(
      `${srcAirport?.city || flight.source} (${flight.terminal || 'T1'})\n${formatDateTime(
        flight.departureTime
      )}`,
      62,
      y + 84
    )
    .text(
      `${dstAirport?.city || flight.destination}\n${formatDateTime(flight.arrivalTime)}`,
      380,
      y + 84
    );

  // Passenger Manifest
  y += 144;
  doc.fillColor('#0B2545').fontSize(13).font('Helvetica-Bold').text('Passenger Details', 45, y);
  y += 20;

  doc.rect(45, y, 505, 24).fill('#F1F5F9');
  doc
    .fillColor('#334155')
    .fontSize(9.5)
    .font('Helvetica-Bold')
    .text('PASSENGER NAME', 58, y + 7)
    .text('AGE', 270, y + 7)
    .text('GENDER', 330, y + 7)
    .text('SEAT NO', 420, y + 7)
    .text('CHECK-IN', 485, y + 7);

  y += 26;
  (booking.passengerDetails || []).forEach((p, idx) => {
    doc
      .fillColor('#0F172A')
      .fontSize(10)
      .font('Helvetica')
      .text(`${idx + 1}. ${p.fullName}`, 58, y + 6, { width: 205, ellipsis: true })
      .text(String(p.age), 270, y + 6)
      .text(p.gender, 330, y + 6)
      .font('Helvetica-Bold')
      .text(p.seatNo, 420, y + 6)
      .font('Helvetica')
      .text(booking.checkInStatus === 'CHECKED_IN' ? 'Checked In' : 'Pending', 485, y + 6);
    y += 24;
    doc.moveTo(45, y).lineTo(550, y).lineWidth(0.5).strokeColor('#E2E8F0').stroke();
  });

  // Fare Summary
  y += 24;
  doc.fillColor('#0B2545').fontSize(13).font('Helvetica-Bold').text('Fare Breakdown', 45, y);
  y += 20;

  const fb = booking.fareBreakdown || {
    baseFare: booking.totalFare,
    seatCharges: 0,
    taxes: 0,
    totalFare: booking.totalFare,
  };

  const rows = [
    ['Base Fare', `INR ${Number(fb.baseFare || 0).toLocaleString('en-IN')}`],
    ['Seat Selection Charges', `INR ${Number(fb.seatCharges || 0).toLocaleString('en-IN')}`],
    ['Aviation Taxes & Fees (12%)', `INR ${Number(fb.taxes || 0).toLocaleString('en-IN')}`],
  ];

  rows.forEach(([label, val]) => {
    doc
      .fillColor('#475569')
      .fontSize(10)
      .font('Helvetica')
      .text(label, 58, y)
      .text(val, 420, y, { width: 120, align: 'right' });
    y += 18;
  });

  doc.moveTo(45, y + 4).lineTo(550, y + 4).lineWidth(1).strokeColor('#CBD5E1').stroke();
  y += 14;
  doc
    .fillColor('#0B2545')
    .fontSize(12)
    .font('Helvetica-Bold')
    .text('Total Amount Paid', 58, y)
    .text(`INR ${Number(fb.totalFare || booking.totalFare || 0).toLocaleString('en-IN')}`, 420, y, {
      width: 120,
      align: 'right',
    });

  // Footer
  doc
    .fillColor('#64748B')
    .fontSize(8.5)
    .font('Helvetica')
    .text(
      'Please carry a valid government-issued photo ID at the airport. Contact: ' +
        `${booking.contactInfo?.email || ''} | ${booking.contactInfo?.phone || ''}`,
      45,
      740,
      { align: 'center', width: 505 }
    );

  await streamPdfToResponse(doc, res, fileName);
}

/**
 * Stream a downloadable PDF Boarding Pass with a secure QR verification reference (FR-12).
 */
export async function streamBoardingPassPdf({ res, booking, flight }) {
  if (!flight) {
    throw new AppError('Flight record associated with this booking was not found', 404, 'FLIGHT_NOT_FOUND');
  }

  const srcAirport = getAirportByCode(flight.source);
  const dstAirport = getAirportByCode(flight.destination);

  const qrPayload = buildSecureQrPayload(booking);
  const qrBuffer = await QRCode.toBuffer(qrPayload, { width: 180, margin: 1 });

  const doc = new PDFDocument({ size: 'A4', margin: 45 });
  const fileName = `SkyBook-BoardingPass-${booking.pnr || booking._id}.pdf`;

  // Boarding Pass Card Container
  doc.roundedRect(40, 45, 515, 345, 12).lineWidth(1.5).strokeColor('#0B2545').stroke();
  doc.rect(40, 45, 515, 62).fill('#0B2545');

  doc.fillColor('#FFFFFF').fontSize(20).font('Helvetica-Bold').text('SKYBOOK BOARDING PASS', 60, 62);
  doc
    .fillColor('#38BDF8')
    .fontSize(12)
    .font('Helvetica-Bold')
    .text(`PNR: ${booking.pnr}`, 415, 58)
    .fontSize(9)
    .text(`REF: ${booking.boardingPassRef || 'N/A'}`, 415, 75);

  // Route & Flight Info
  doc
    .fillColor('#0B2545')
    .fontSize(26)
    .font('Helvetica-Bold')
    .text(flight.source, 60, 126)
    .text('-->', 140, 126)
    .text(flight.destination, 200, 126);

  doc
    .fillColor('#475569')
    .fontSize(10)
    .font('Helvetica')
    .text(`${srcAirport?.city || flight.source} to ${dstAirport?.city || flight.destination}`, 60, 160);

  // Grid Details
  const details = [
    ['PASSENGER(S)', booking.passengerDetails.map((p) => p.fullName).join(', '), 60, 195],
    ['FLIGHT', `${flight.airline} (${flight.flightNumber})`, 60, 245],
    ['CLASS', booking.travelClass.toUpperCase(), 230, 245],
    ['SEAT(S)', booking.selectedSeats.map((s) => s.seatNo).join(', '), 60, 295],
    ['GATE', booking.boardingGate || flight.gate || 'A12', 180, 295],
    ['TERMINAL', flight.terminal || 'T1', 260, 295],
    ['DEPARTURE', formatDateTime(flight.departureTime), 60, 340],
  ];

  details.forEach(([label, value, x, y]) => {
    doc.fillColor('#64748B').fontSize(8.5).font('Helvetica-Bold').text(label, x, y);
    doc.fillColor('#0F172A').fontSize(11.5).font('Helvetica-Bold').text(value, x, y + 12, {
      width: 310,
      ellipsis: true,
    });
  });

  // QR Code Box
  doc.image(qrBuffer, 385, 130, { width: 145 });
  doc
    .fillColor('#64748B')
    .fontSize(8.5)
    .font('Helvetica')
    .text('SCAN AT BOARDING GATE', 385, 285, { width: 145, align: 'center' })
    .text(booking.boardingPassRef || '', 385, 298, { width: 145, align: 'center' });

  await streamPdfToResponse(doc, res, fileName);
}
