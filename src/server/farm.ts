// The player's own farm: read it, run an action on it.
import type { FarmAction, FarmEvent } from '@petfarm/core';
import { apply } from '@petfarm/core/server';
import type { User } from './auth';
import { db } from './db';
import type { Farm } from './farms';
import { freshRng, lockFarm, saveFarm, settleLocked } from './farms';
import { rules } from './rules';
import { FIGHT_ACTIONS, farmAction } from './schemas';
import { ApiError, refused } from './http';

export async function getFarm(user: User, now: number): Promise<{ rev: number; savedAt: number; state: Farm['state'] }> {
  return db().transaction(async (tx) => {
    const { farm } = await settleLocked(tx, await lockFarm(tx, user.id), now);
    return { rev: farm.rev, savedAt: now, state: farm.state };
  });
}

export async function runAction(user: User, raw: { type: string }, now: number): Promise<{ rev: number; state: Farm['state']; events: FarmEvent[] }> {
  return db().transaction(async (tx) => {
    const farm = await lockFarm(tx, user.id);
    if (FIGHT_ACTIONS.has(raw.type)) {
      const { farm: f } = await settleLocked(tx, farm, now);
      throw refused({ code: 'invalid', detail: 'fights use /api/v1/battles' }, f);
    }
    const parsed = farmAction.safeParse(raw);
    if (!parsed.success) throw new ApiError(400, 'invalid', parsed.error.issues.map((i) => `action.${i.path.join('.')}: ${i.message}`).join('; '));
    const r = apply(farm.state, parsed.data as FarmAction, { rules, now, rng: freshRng(), origin: 'player' });
    if (r.error) {
      // The rules said no; whatever settling changed (a missed day, a death) is still kept.
      const kept = r.state !== farm.state && r.events.length > 0 ? await saveFarm(tx, farm, r.state, now) : { ...farm, state: r.state };
      throw refused(r.error, kept);
    }
    const saved = await saveFarm(tx, farm, r.state, now);
    return { rev: saved.rev, state: saved.state, events: r.events };
  });
}
