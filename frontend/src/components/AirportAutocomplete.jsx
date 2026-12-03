import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';

let cachedAirportsPromise = null;

function fetchAllAirportsCached() {
  if (!cachedAirportsPromise) {
    cachedAirportsPromise = apiClient
      .get('/flights/airports')
      .then((res) => res.data?.airports || [])
      .catch(() => {
        cachedAirportsPromise = null;
        return [];
      });
  }
  return cachedAirportsPromise;
}

export default function AirportAutocomplete({
  label,
  value,
  onChange,
  placeholder = 'City or IATA code (e.g. DEL)',
  id,
}) {
  const [query, setQuery] = useState(value || '');
  const [airports, setAirports] = useState([]);
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!value) {
      setQuery('');
      return;
    }
    if (query.toUpperCase().includes(`(${value.toUpperCase()})`)) {
      return;
    }
    let active = true;
    fetchAllAirportsCached().then((list) => {
      if (!active) return;
      const match = list.find((a) => a.code.toUpperCase() === value.toUpperCase());
      setQuery(match ? `${match.city} (${match.code})` : value);
    });
    return () => {
      active = false;
    };
  }, [value]);

  useEffect(() => {
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    let active = true;
    const isFormatted = /\(([A-Z]{3})\)$/.test(query.trim());
    const q = isFormatted ? '' : query.trim().toLowerCase();

    fetchAllAirportsCached().then((list) => {
      if (!active) return;
      const filtered = !q
        ? list
        : list.filter(
            (a) =>
              a.code.toLowerCase().includes(q) ||
              a.city.toLowerCase().includes(q) ||
              a.name.toLowerCase().includes(q)
          );
      setAirports(filtered);
    });

    return () => {
      active = false;
    };
  }, [query]);

  const handleSelect = (airport) => {
    setQuery(`${airport.city} (${airport.code})`);
    onChange(airport.code, airport);
    setOpen(false);
  };

  return (
    <div className="position-relative" ref={containerRef}>
      {label && (
        <label htmlFor={id} className="form-label small fw-semibold text-secondary mb-1">
          {label}
        </label>
      )}
      <input
        id={id}
        type="text"
        className="form-control"
        value={query}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          const val = e.target.value;
          setQuery(val);
          setOpen(true);
          const trimmed = val.trim().toUpperCase();
          if (/^[A-Z]{3}$/.test(trimmed)) {
            onChange(trimmed);
          }
        }}
      />

      {open && airports.length > 0 && (
        <div className="sb-autocomplete-dropdown">
          {airports.map((airport) => (
            <div
              key={airport.code}
              className="sb-autocomplete-item d-flex justify-content-between align-items-center"
              onMouseDown={() => handleSelect(airport)}
            >
              <div>
                <div className="fw-semibold small text-dark">{airport.city}</div>
                <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                  {airport.name}
                </div>
              </div>
              <span className="badge bg-primary-subtle text-primary-emphasis font-mono">
                {airport.code}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
