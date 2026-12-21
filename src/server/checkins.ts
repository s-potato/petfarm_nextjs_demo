// Check-ins from the outside system (an attendance or habit app) by Check-in ID.
import { apply } from '@petfarm/core/server';
import { eq } from 'drizzle-orm';
import { db, schema } from './db';
import { announce } from './events';
import { dayOf, freshRng, lockFarm, saveFarm, settleLocked } from './farms';
import { notFound, refused } from './http';
import { rules } from './rules';

export interface CheckinResult {
  day: string;
  onTime: boolean;
  /** The day already had a check-in: this one changed nothing. */
  repeated: boolean;
}

/** Records a check-in now. The server's clock decides the day and whether it is on time. */
export async function recordCheckin(checkinId: string, now: number): Promise<CheckinResult> {
  return db().transaction(async (tx) => {
    const [user] = await tx.select({ id: schema.users.id }).from(schema.users)
      .where(eq(schema.users.checkinId, checkinId.toUpperCase())).limit(1);
    if (!user) throw notFound('checkinId');
    const { farm } = await settleLocked(tx, await lockFarm(tx, user.id), now);
    const day = dayOf(farm.state, now);
    const before = farm.state.checkins.find((c) => c.day === day);
    if (before) return { day, onTime: before.onTime, repeated: true };
    const r = apply(farm.state, { type: 'checkin' }, { rules, now, rng: freshRng(), origin: 'system' });
    if (r.error) throw refused(r.error);
    const saved = await saveFarm(tx, farm, r.state, now);
    await announce(tx, user.id, { type: 'farm', rev: saved.rev });
    const rec = saved.state.checkins.find((c) => c.day === day);
    return { day, onTime: rec?.onTime ?? false, repeated: false };
  });
}
