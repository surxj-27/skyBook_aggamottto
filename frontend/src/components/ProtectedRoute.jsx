import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function ProtectedRoute({ children, requireAdmin = false }) {
  const { isAuthenticated, isAdmin, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="container py-5 text-center">
        <div className="spinner-border text-primary" role="status" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  }

  if (requireAdmin && !isAdmin) {
    return (
      <div className="container py-5">
        <div className="alert alert-danger shadow-sm">
          <h5 className="alert-heading">403 — Access Denied</h5>
          <p className="mb-0">
            This area is restricted to authorized airline administrators only.
          </p>
        </div>
      </div>
    );
  }

  return children;
}
