// Reading, locking and saving farms. Every change runs in one transaction with the farm rows locked
// (several farms always in the same order, by user id, so two requests can't wait on each other).
import { randomInt } from 'node:crypto';
import type { FarmEvent, FarmState, Rng } from '@petfarm/core';
import { mulberry32 } from '@petfarm/core';
import { farmDay, fightForPlayer, settle, teamSnapshot, totalLevel } from '@petfarm/core/server';
import { eq, inArray } from 'drizzle-orm';
import { db, schema } from './db';
import type { Tx } from './db';
import { notFound } from './http';
import { rules } from './rules';

export interface Farm {
  userId: string;
  rev: number;
  state: FarmState;
}

/** A farm as its player may see it: a fight in it without what would tell them its next turns. */
export const farmForPlayer = (s: FarmState): FarmState => (s.battle ? { ...s, battle: fightForPlayer(s.battle) } : s);

/** Fresh randomness for one request (hatch rolls, fight seeds). */
export const freshRng = (): Rng => mulberry32(randomInt(0, 2 ** 32 - 1));

/** Locks farms for the rest of the transaction, in user id order. Missing farms are left out. */
export async function lockFarms(tx: Tx, userIds: readonly string[]): Promise<Map<string, Farm>> {
  const out = new Map<string, Farm>();
  for (const id of [...new Set(userIds)].sort()) {
    const [row] = await tx
      .select({ userId: schema.farms.userId, rev: schema.farms.rev, state: schema.farms.state })
      .from(schema.farms).where(eq(schema.farms.userId, id)).for('update');
    if (row) out.set(id, row);
  }
  return out;
}

export async function lockFarm(tx: Tx, userId: string): Promise<Farm> {
  const farm = (await lockFarms(tx, [userId])).get(userId);
  if (!farm) throw notFound('farm');
  return farm;
}

/** Farms to read without changing them (views of other players), each settled to now in memory. */
export async function readFarms(userIds: readonly string[], now: number): Promise<Map<string, Farm>> {
  if (userIds.length === 0) return new Map();
  const rows = await db()
    .select({ userId: schema.farms.userId, rev: schema.farms.rev, state: schema.farms.state })
    .from(schema.farms).where(inArray(schema.farms.userId, [...new Set(userIds)]));
  return new Map(rows.map((r) => [r.userId, { ...r, state: settle(r.state, now, rules).state }]));
}

/** The columns kept beside the farm for queries. */
function derived(s: FarmState, now: number) {
  const onTime = s.checkins.filter((c) => c.onTime).map((c) => c.day).sort();
  return {
    totalLevel: totalLevel(s),
    battlePoints: s.battles.points,
    wins: s.battles.wins,
    losses: s.battles.losses,
    hasTeam: teamSnapshot(s, rules).length > 0,
    lastOnTimeDay: onTime.at(-1) ?? null,
    checkedAt: new Date(now),
    updatedAt: new Date(now),
  };
}

export async function insertFarm(tx: Tx, state: FarmState, now: number): Promise<Farm> {
  await tx.insert(schema.farms).values({ userId: state.userId, state, rev: 1, ...derived(state, now) });
  return { userId: state.userId, rev: 1, state };
}

/** Saves a changed farm (its revision goes up by one). The farm must be locked. */
export async function saveFarm(tx: Tx, farm: Farm, state: FarmState, now: number): Promise<Farm> {
  const rev = farm.rev + 1;
  await tx.update(schema.farms).set({ state, rev, ...derived(state, now) }).where(eq(schema.farms.userId, farm.userId));
  return { userId: farm.userId, rev, state };
}

/**
 * Brings a locked farm up to now. Saved only when something happened (a missed day, a death, feathers), or when a fight
 * from an older version got its new shape and its time to finish: plain care decay is worked out again from the saved
 * farm each time, as the overlay does.
 */
export async function settleLocked(tx: Tx, farm: Farm, now: number): Promise<{ farm: Farm; events: FarmEvent[] }> {
  const r = settle(farm.state, now, rules);
  if (r.events.length === 0 && r.state.battle?.v === farm.state.battle?.v) return { farm: { ...farm, state: r.state }, events: [] };
  return { farm: await saveFarm(tx, farm, r.state, now), events: r.events };
}

export const dayOf = (s: FarmState, now: number): string => farmDay(s, rules, now);
