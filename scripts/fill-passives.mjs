// For a database from before 0.3.0: run once after the update, so that every saved chicken has the field
// 0.3.0 adds. It has no effect in the game yet.
//
//   node scripts/fill-passives.mjs --dry-run    only counts
//   node scripts/fill-passives.mjs
//
// The server works without it: it fills the field in each time it reads a farm, always with the same
// value, and saves it with the farm's next change. This writes it for farms nobody opens too. Running it
// again changes nothing, and the server can stay up.
import { presets } from '@petfarm/core';
import { fillPassives } from '@petfarm/core/server';
import postgres from 'postgres';

try {
  process.loadEnvFile('.env');
} catch {
  // No .env: DATABASE_URL comes from the environment.
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (see .env.example).');
  process.exit(1);
}
const dryRun = process.argv.includes('--dry-run');
// The built-in species. If src/server/rules.ts adds some with `species.extra`, give them here too.
const rules = presets.dailyCheckin();

const sql = postgres(process.env.DATABASE_URL, { max: 1 });
try {
  const users = await sql`select user_id from farms order by user_id`;
  let farms = 0;
  let chickens = 0;
  for (const { user_id: id } of users) {
    // One farm at a time, locked like any other change, so a request running now can't be overwritten.
    await sql.begin(async (tx) => {
      const [row] = await tx`select state from farms where user_id = ${id} for update`;
      if (!row) return;
      const filled = fillPassives(row.state, rules);
      if (filled === row.state) return;
      farms += 1;
      chickens += filled.chickens.filter((c, i) => c !== row.state.chickens[i]).length;
      if (!dryRun) await tx`update farms set state = ${tx.json(filled)} where user_id = ${id}`;
    });
  }
  console.log(`${users.length} farms: ${dryRun ? 'would fill' : 'filled'} ${chickens} chickens in ${farms} farms`);
} finally {
  await sql.end();
}
