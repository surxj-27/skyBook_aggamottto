export const AIRPORTS = [
  { code: 'DEL', city: 'New Delhi', name: 'Indira Gandhi International Airport', country: 'India', terminal: 'T3' },
  { code: 'BOM', city: 'Mumbai', name: 'Chhatrapati Shivaji Maharaj International Airport', country: 'India', terminal: 'T2' },
  { code: 'BLR', city: 'Bengaluru', name: 'Kempegowda International Airport', country: 'India', terminal: 'T1' },
  { code: 'MAA', city: 'Chennai', name: 'Chennai International Airport', country: 'India', terminal: 'T1' },
  { code: 'CCU', city: 'Kolkata', name: 'Netaji Subhas Chandra Bose International Airport', country: 'India', terminal: 'T2' },
  { code: 'HYD', city: 'Hyderabad', name: 'Rajiv Gandhi International Airport', country: 'India', terminal: 'T1' },
  { code: 'GOI', city: 'Goa', name: 'Dabolim Airport', country: 'India', terminal: 'T1' },
  { code: 'PNQ', city: 'Pune', name: 'Pune International Airport', country: 'India', terminal: 'T1' },
  { code: 'AMD', city: 'Ahmedabad', name: 'Sardar Vallabhbhai Patel International Airport', country: 'India', terminal: 'T1' },
  { code: 'COK', city: 'Kochi', name: 'Cochin International Airport', country: 'India', terminal: 'T1' },
  { code: 'JAI', city: 'Jaipur', name: 'Jaipur International Airport', country: 'India', terminal: 'T2' },
  { code: 'LKO', city: 'Lucknow', name: 'Chaudhary Charan Singh International Airport', country: 'India', terminal: 'T3' },
  { code: 'GAU', city: 'Guwahati', name: 'Lokpriya Gopinath Bordoloi International Airport', country: 'India', terminal: 'T1' },
  { code: 'IXC', city: 'Chandigarh', name: 'Shaheed Bhagat Singh International Airport', country: 'India', terminal: 'T1' },
  { code: 'DXB', city: 'Dubai', name: 'Dubai International Airport', country: 'UAE', terminal: 'T3' },
  { code: 'SIN', city: 'Singapore', name: 'Singapore Changi Airport', country: 'Singapore', terminal: 'T3' },
];

export const AIRPORT_MAP = Object.fromEntries(AIRPORTS.map((airport) => [airport.code, airport]));

export function getAirportByCode(code) {
  if (!code) return null;
  return AIRPORT_MAP[String(code).trim().toUpperCase()] || null;
}

export function searchAirports(query = '') {
  const q = String(query).trim().toLowerCase();
  if (!q) return AIRPORTS;
  return AIRPORTS.filter(
    (airport) =>
      airport.code.toLowerCase().includes(q) ||
      airport.city.toLowerCase().includes(q) ||
      airport.name.toLowerCase().includes(q)
  );
}
