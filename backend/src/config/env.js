import dotenv from 'dotenv';

dotenv.config();

const parseNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const env = {
  port: parseNumber(process.env.PORT, 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: process.env.MONGODB_URI || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-skybook-insecure-fallback-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  duffelAccessToken: process.env.DUFFEL_ACCESS_TOKEN || '',
  seatHoldMinutes: parseNumber(process.env.SEAT_HOLD_MINUTES, 10),
  checkInOpenHoursBefore: parseNumber(process.env.CHECKIN_OPEN_HOURS_BEFORE, 48),
  checkInCloseMinutesBefore: parseNumber(process.env.CHECKIN_CLOSE_MINUTES_BEFORE, 45),
};
