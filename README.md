# SkyBook — Flight Search, Booking & Check-in Platform

> **Search, book and board, without ever selling a seat twice.**  
> Team **TRIKON** • Project Agamotto (WEB-M3)

## Features Implemented

### Core Requirements (FR-01 to FR-09)
- **Authentication & RBAC (`FR-01`)**: `bcryptjs` password hashing, signed JWT authentication, public registration restricted strictly to `passenger` accounts (admin registration returns HTTP `403`), and server-side role enforcement (`401`/`403`).
- **Flight Search & Autocomplete (`FR-02`, `FR-03`)**: Airport autocomplete with IATA codes (`DEL`, `BOM`, `BLR`, `GOI`, `HYD`, etc.), live seat availability counts, filters (airline, stops, departure window, max fare), and sorting (cheapest, fastest, earliest).
- **Interactive Seat Map (`FR-04`)**: Business (2-2) and Economy (3-3) cabin map showing Available, Held, and Booked seats with seat-level pricing.
- **Double-Booking Prevention (`FR-06`)**: Unique compound index on `(flightId, seatNo)` + atomic `findOneAndUpdate` inside MongoDB multi-document transactions (all-or-nothing multi-seat reservations, returning HTTP `409 Conflict` on contention).
- **Strict Razorpay Test Mode (`FR-07`, `FR-08`)**: Backend order creation from authoritative backend fare calculation, HMAC-SHA256 constant-time signature verification, server-side Razorpay API payment status & amount verification, atomic `HELD → BOOKED` seat transition, unique PNR generation, and downloadable PDF e-tickets (`pdfkit`).
- **My Trips & Cancellation (`FR-09`)**: Owner-only access, upcoming vs previous/cancelled tabs, seat release on cancellation, and refund status tracking.

### Bonus Victory Tier (FR-10 to FR-14)
- **Airline Admin Dashboard (`FR-10`)**: Add flights (auto-generating 84 seats), edit fares, cancel flights (auto-cancelling/refunding affected bookings), view bookings, and inspect load factor & revenue per route.
- **Price Insights & Fare Calendar (`FR-11`)**: 15-day cheapest daily fare calendar with `Low` / `Typical` / `High` dataset badges and explicit scope disclaimer.
- **Web Check-in & QR Boarding Pass (`FR-12`)**: PNR lookup, passenger/seat verification, live QR code generation (`qrcode`), and downloadable PDF boarding pass.
- **Automatic 10-Minute Seat Hold & Sweeper (`FR-13`)**: Seats are held for 10 minutes (`holdExpiresAt`) and swept every 60 seconds by a background job.
- **Failed Payment Handling (`FR-14`)**: Safe failure recording without confirming bookings or issuing PNRs, with retry support while hold is active.

---

## Setup & Configuration

### 1. Backend Configuration
Create `backend/.env` from `backend/.env.example`:
```env
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/skybook?retryWrites=true&w=majority
JWT_SECRET=your-strong-random-jwt-secret
JWT_EXPIRES_IN=7d
CLIENT_URL=http://localhost:5173
RAZORPAY_KEY_ID=rzp_test_your_key_id
RAZORPAY_KEY_SECRET=your_razorpay_test_secret
SEAT_HOLD_MINUTES=10
```

> **Note:** MongoDB transactions require a replica set (MongoDB Atlas provides a replica set by default).

Install & seed the database:
```bash
cd backend
npm install
npm run seed
npm run dev
```

Seeded accounts created by `npm run seed`:
- **Admin:** `admin@skybook.in` / `Admin@123`
- **Passenger:** `passenger@skybook.in` / `Passenger@123`

### 2. Frontend Configuration
Create `frontend/.env` from `frontend/.env.example` (optional in local dev since Vite proxies `/api` to `http://localhost:5000`):
```bash
cd frontend
npm install
npm run dev
```

### 3. Running Automated Tests
```bash
cd backend
npm test
```
