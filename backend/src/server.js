import { createApp } from './app.js';
import { connectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { startSeatHoldSweeper } from './services/seatSweeper.js';

async function bootstrap() {
  await connectDatabase();
  const app = createApp();
  startSeatHoldSweeper(60 * 1000);

  app.listen(env.port, () => {
    console.log(`SkyBook API server running on http://localhost:${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start SkyBook server:', err);
  process.exit(1);
});
