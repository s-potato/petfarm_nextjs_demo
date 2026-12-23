// Who the player is: created on the first visit, renamed, or given a new Check-in ID.
import { createFarm, isValidTimeZone } from '@petfarm/core';
import { eq } from 'drizzle-orm';
import type { User } from './auth';
import { hashToken, newCheckinId, newDisplayName, newToken } from './auth';
import { db, schema } from './db';
import { sessionRules } from './daysOff';
import { freshRng, insertFarm, lockFarm, saveFarm } from './farms';

export interface SessionView {
  userId: string;
  displayName: string;
  checkinId: string;
  timezone: string;
  rules: ReturnType<typeof sessionRules>;
  /** The optional routes of the REST contract this server has. */
  features: string[];
  token?: string;
}

/** GET /api/v1/players?q= and GET /api/v1/trades/partners/:id. */
export const FEATURES = ['playerSearch', 'tradePartner'];

export const sessionOf = (u: User, now: number): SessionView => ({
  userId: u.id, displayName: u.displayName, checkinId: u.checkinId, timezone: u.timezone,
  rules: sessionRules(u.timezone, now), features: FEATURES,
});

const isUniqueClash = (e: unknown): boolean => (e as { code?: string; cause?: { code?: string } })?.code === '23505'
  || (e as { cause?: { code?: string } })?.cause?.code === '23505';

/** A new player with a new farm (an egg in the care slot). */
export async function createSession(timezone: string | undefined, now: number): Promise<SessionView> {
  const tz = timezone && isValidTimeZone(timezone) ? timezone : 'UTC';
  const token = newToken();
  // A Check-in ID can clash with an existing one (1 in millions): try another.
  for (let attempt = 0; ; attempt++) {
    try {
      const user = await db().transaction(async (tx) => {
        const [u] = await tx.insert(schema.users).values({
          tokenHash: hashToken(token), checkinId: newCheckinId(), displayName: newDisplayName(), timezone: tz, createdAt: new Date(now),
        }).returning();
        await insertFarm(tx, createFarm({ userId: u!.id, timezone: tz, now, rng: freshRng(), ownerName: u!.displayName }), now);
        return u!;
      });
      return { ...sessionOf(user, now), token };
    } catch (e) {
      if (!isUniqueClash(e) || attempt >= 4) throw e;
    }
  }
}

export async function updateSession(user: User, patch: { displayName?: string; newCheckinId?: true }, now: number): Promise<SessionView> {
  for (let attempt = 0; ; attempt++) {
    try {
      const updated = await db().transaction(async (tx) => {
        const set: Partial<typeof schema.users.$inferInsert> = {};
        if (patch.displayName) set.displayName = patch.displayName;
        if (patch.newCheckinId) set.checkinId = newCheckinId();
        if (Object.keys(set).length === 0) return user;
        const [u] = await tx.update(schema.users).set(set).where(eq(schema.users.id, user.id)).returning();
        // Chickens hatched from now on carry the new name as their original owner's.
        if (patch.displayName) {
          const farm = await lockFarm(tx, user.id);
          await saveFarm(tx, farm, { ...farm.state, ownerName: patch.displayName }, now);
        }
        return u!;
      });
      return sessionOf(updated, now);
    } catch (e) {
      if (!isUniqueClash(e) || attempt >= 4) throw e;
    }
  }
}
