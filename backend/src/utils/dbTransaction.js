import mongoose from 'mongoose';
import { AppError } from './errors.js';

let transactionsSupported = false;

export function setTransactionSupport(supported) {
  transactionsSupported = Boolean(supported);
}

export function isTransactionSupported() {
  return transactionsSupported;
}

/**
 * Execute work inside a MongoDB multi-document transaction when connected to a replica set/mongos.
 * When connected to a standalone local MongoDB instance, executes with explicit compensating rollback
 * so single-document atomic operations remain safe without failing with IllegalOperation (code 20).
 */
export async function runWithTransaction(workFn, compensateFn = null) {
  if (transactionsSupported) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await workFn(session);
      });
      return result;
    } catch (err) {
      if (
        err?.code === 112 ||
        err?.errorLabels?.includes('TransientTransactionError') ||
        /WriteConflict/i.test(err?.message || '')
      ) {
        throw new AppError(
          'One or more selected seats are currently being reserved by another passenger. Please choose another seat.',
          409,
          'SEAT_CONFLICT'
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  // Standalone MongoDB path: execute with explicit compensating rollback on failure
  try {
    return await workFn(null);
  } catch (err) {
    if (typeof compensateFn === 'function') {
      try {
        await compensateFn();
      } catch (compErr) {
        console.error('[Transaction Compensation Error]', compErr);
      }
    }
    throw err;
  }
}
