import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function Navbar() {
  const { user, isAuthenticated, isAdmin, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  return (
    <nav className="navbar navbar-expand-lg navbar-dark sb-navbar sticky-top py-2">
      <div className="container">
        <Link className="navbar-brand d-flex align-items-center gap-2 fw-bold" to="/">
          <span className="sb-brand-badge">
            <i className="bi bi-airplane-fill" />
          </span>
          <span>SkyBook</span>
        </Link>

        <button
          className="navbar-toggler"
          type="button"
          data-bs-toggle="collapse"
          data-bs-target="#skybookNav"
          aria-controls="skybookNav"
          aria-expanded="false"
          aria-label="Toggle navigation"
        >
          <span className="navbar-toggler-icon" />
        </button>

        <div className="collapse navbar-collapse" id="skybookNav">
          <ul className="navbar-nav me-auto mb-2 mb-lg-0 ms-lg-3 gap-lg-1">
            <li className="nav-item">
              <NavLink className="nav-link" to="/" end>
                <i className="bi bi-search me-1" /> Search Flights
              </NavLink>
            </li>
            <li className="nav-item">
              <NavLink className="nav-link" to="/fare-calendar">
                <i className="bi bi-calendar3 me-1" /> Fare Calendar
              </NavLink>
            </li>
            {isAuthenticated && (
              <>
                <li className="nav-item">
                  <NavLink className="nav-link" to="/my-trips">
                    <i className="bi bi-luggage me-1" /> My Trips
                  </NavLink>
                </li>
                <li className="nav-item">
                  <NavLink className="nav-link" to="/check-in">
                    <i className="bi bi-qr-code-scan me-1" /> Web Check-in
                  </NavLink>
                </li>
              </>
            )}
            {isAdmin && (
              <li className="nav-item">
                <NavLink className="nav-link text-info fw-semibold" to="/admin">
                  <i className="bi bi-speedometer2 me-1" /> Admin Dashboard
                </NavLink>
              </li>
            )}
          </ul>

          <div className="d-flex align-items-center gap-2">
            {isAuthenticated ? (
              <>
                <span className="text-light small me-2 d-none d-md-inline">
                  <i className="bi bi-person-circle me-1" />
                  {user.name}{' '}
                  <span className="badge bg-info text-dark text-uppercase ms-1">
                    {user.role}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-outline-light btn-sm"
                  onClick={handleLogout}
                >
                  Logout
                </button>
              </>
            ) : (
              <>
                <Link className="btn btn-outline-light btn-sm" to="/login">
                  Log In
                </Link>
                <Link className="btn btn-info text-dark fw-semibold btn-sm" to="/register">
                  Sign Up
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
