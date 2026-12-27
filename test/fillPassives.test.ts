// The one-off script for databases from before 0.3.0, run the way the README says.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { sqlClient } from '@/server/db';
import { T0, farmOf, giveChickens, newPlayer } from './api';

const run = (...args: string[]) =>
  execFileSync(process.execPath, ['scripts/fill-passives.mjs', ...args], { env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL }, encoding: 'utf8' }).trim();

interface SavedChicken {
  id: string;
  speciesId: string | null;
  passiveSlot?: string | null;
}
const saved = async (): Promise<Map<string, SavedChicken[]>> => {
  const rows = await sqlClient()<{ user_id: string; state: { chickens: SavedChicken[] } }[]>`select user_id, state from farms`;
  return new Map(rows.map((r) => [r.user_id, r.state.chickens]));
};
const hatched = (list: SavedChicken[]) => list.filter((c) => c.speciesId);

/** Takes the field out of every saved chicken, as 0.2.0 saved them. */
const asBefore = () => sqlClient()`
  update farms set state = jsonb_set(state, '{chickens}', (select jsonb_agg(c - 'passiveSlot') from jsonb_array_elements(state->'chickens') c))`;

describe('scripts/fill-passives.mjs', () => {
  it('fills the chickens that lack the field, once, and with what the server itself would use', async () => {
    const [ana, bo] = [await newPlayer(), await newPlayer()];
    await giveChickens(ana, [3, 7]);
    await giveChickens(bo, [10]);
    await newPlayer(); // only an egg: nothing to fill
    await asBefore();
    expect([...(await saved()).values()].flat().some((c) => 'passiveSlot' in c)).toBe(false);
    const seen = hatched((await farmOf(ana, T0)).chickens as unknown as SavedChicken[]).map((c) => [c.id, c.passiveSlot]);

    expect(run('--dry-run')).toBe('3 farms: would fill 3 chickens in 2 farms');
    expect([...(await saved()).values()].flat().some((c) => 'passiveSlot' in c)).toBe(false);

    expect(run()).toBe('3 farms: filled 3 chickens in 2 farms');
    const after = await saved();
    for (const list of after.values()) for (const c of hatched(list)) expect(c.passiveSlot).toBeTruthy();
    expect(hatched(after.get(ana.userId)!).map((c) => [c.id, c.passiveSlot])).toEqual(seen);

    expect(run()).toBe('3 farms: filled 0 chickens in 0 farms');
    expect(await saved()).toEqual(after);
  });
});
