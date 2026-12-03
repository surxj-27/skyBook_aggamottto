import mongoose from 'mongoose';
import { env } from './env.js';
import { setTransactionSupport } from '../utils/dbTransaction.js';

/**
 * Connect to MongoDB (local or Atlas) and detect replica-set transaction support.
 */
export async function connectDatabase(uri = env.mongodbUri) {
  if (!uri) {
    throw new Error('MONGODB_URI is required in backend/.env to connect to MongoDB.');
  }

  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);

  let supportsTransactions = false;
  try {
    const info = await mongoose.connection.db.admin().command({ hello: 1 });
    supportsTransactions = Boolean(info.setName || info.msg === 'isdbgrid');
  } catch {
    supportsTransactions = false;
  }

  setTransactionSupport(supportsTransactions);

  if (supportsTransactions) {
    console.log('[MongoDB] Connected (Replica Set) — multi-document transactions enabled.');
  } else {
    console.log(
      '[MongoDB] Connected (Standalone) — using atomic single-document ops + compensating rollbacks.'
    );
  }

  return mongoose.connection;
}
