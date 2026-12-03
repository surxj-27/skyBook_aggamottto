import crypto from 'node:crypto';
import { Booking } from '../models/Booking.js';

const PNR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomPnrCode(length = 6) {
  let code = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) {
    code += PNR_ALPHABET[bytes[i] % PNR_ALPHABET.length];
  }
  return code;
}

/**
 * Generate a collision-free unique PNR against the Bookings collection.
 */
export async function generateUniquePnr(session = null) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = randomPnrCode(6);
    const existing = await Booking.exists({ pnr: candidate }).session(session);
    if (!existing) {
      return candidate;
    }
  }
  throw new Error('Unable to generate a unique PNR after multiple attempts');
}
