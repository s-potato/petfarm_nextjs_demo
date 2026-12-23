import { beforeEach } from 'vitest';

try {
  process.loadEnvFile('.env');
} catch {
  // The variables come from the environment.
}
// The app's code reads DATABASE_URL: point it at the test database, which every test empties.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.CHECKIN_API_KEY = 'test-checkin-key';
process.env.ADMIN_API_KEY = 'test-admin-key';

beforeEach(async () => {
  const { sqlClient } = await import('@/server/db');
  await sqlClient()`truncate table battles, trade_offers, farms, users, days_off cascade`;
  // The days off were emptied too: read them again.
  (await import('@/server/daysOff')).forgetDaysOff();
});
