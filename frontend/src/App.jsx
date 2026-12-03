import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import Navbar from './components/Navbar';
import ProtectedRoute from './components/ProtectedRoute';
import HomePage from './pages/HomePage';
import SearchResultsPage from './pages/SearchResultsPage';
import BookingCheckoutPage from './pages/BookingCheckoutPage';
import BookingConfirmationPage from './pages/BookingConfirmationPage';
import MyTripsPage from './pages/MyTripsPage';
import CheckInPage from './pages/CheckInPage';
import FareCalendarPage from './pages/FareCalendarPage';
import AdminDashboardPage from './pages/AdminDashboardPage';
import { LoginPage, RegisterPage } from './pages/AuthPages';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="d-flex flex-column min-vh-100">
          <Navbar />
          <main className="flex-grow-1">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/search" element={<SearchResultsPage />} />
              <Route path="/fare-calendar" element={<FareCalendarPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />

              <Route
                path="/book/:flightId"
                element={
                  <ProtectedRoute>
                    <BookingCheckoutPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/confirmation/:bookingId"
                element={
                  <ProtectedRoute>
                    <BookingConfirmationPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/my-trips"
                element={
                  <ProtectedRoute>
                    <MyTripsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/check-in"
                element={
                  <ProtectedRoute>
                    <CheckInPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin"
                element={
                  <ProtectedRoute requireAdmin>
                    <AdminDashboardPage />
                  </ProtectedRoute>
                }
              />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>
          <footer className="bg-white border-top py-3 mt-5">
            <div className="container d-flex flex-wrap justify-content-between align-items-center small text-muted">
              <span>SkyBook — Team TRIKON (Project Agamotto)</span>
              <span>Search, book and board, without ever selling a seat twice.</span>
            </div>
          </footer>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}
