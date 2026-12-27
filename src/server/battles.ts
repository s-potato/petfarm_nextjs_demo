// Fights. A fight runs inside the attacker's farm (FarmState.battle) through @petfarm/core's reducer,
// which counts the day's real fights, gives EXP and keeps the record. Against a player, both teams
// are the gardens when the fight starts; the defender's side is played by the bot AI. When a real fight
// against a player ends, the rewards go to both farms (applyPvpResult), and the defender hears of it.
//
// The farm keeps the fight whole. Every answer goes through fightForPlayer first (farmForPlayer for a farm), or the
// player could read the seed and the foe's hidden chickens out of it.
import type { BattleAction, BattleState, FarmEvent, OpponentSpec } from '@petfarm/core';
import { applyPvpResult, apply, fightForPlayer, settle, teamSnapshot } from '@petfarm/core/server';
import { and, asc, eq, lte, or } from 'drizzle-orm';
import type { User } from './auth';
import { db, schema } from './db';
import type { Tx } from './db';
import { announce } from './events';
import type { Farm } from './farms';
import { dayOf, freshRng, lockFarm, lockFarms, readFarms, saveFarm } from './farms';
import { ApiError, notFound, refused } from './http';
import { rules } from './rules';

export interface FightReply {
  battle: BattleState;
  events: FarmEvent[];
}

export interface StartInput {
  mode: 'real' | 'practice';
  opponent: 'bot' | 'player';
  opponentId?: string;
  aiLevel?: 'easy' | 'normal';
}

const ctx = (now: number) => ({ rules, now, rng: freshRng(), origin: 'player' as const });

/** The defender's side of a fight between players that just ended: their record, their basket, and the news. */
async function rewardDefender(tx: Tx, defender: Farm, state: Farm['state'], now: number): Promise<void> {
  const saved = await saveFarm(tx, defender, state, now);
  await announce(tx, defender.userId, { type: 'farm', rev: saved.rev });
  await announce(tx, defender.userId, { type: 'inbox' });
}

/**
 * Ends the real fights that ran out of time: this player's, against them or by them, or everybody's (a batch). The
 * attacker's farm loses such a fight whenever it is brought up to now; here the fight is written down too, and the
 * defender gets the win. Called before anything that shows or changes a farm, so nobody has to open the fight again.
 */
export async function endLateFights(now: number, userId?: string): Promise<void> {
  const hours = rules.battle.real.finishWithinHours;
  if (hours === null) return;
  const b = schema.battles;
  const late = await db().select({ id: b.id, attackerId: b.attackerId, defenderId: b.defenderId }).from(b).where(and(
    eq(b.status, 'active'), eq(b.mode, 'real'), lte(b.createdAt, new Date(now - hours * 3600_000)),
    ...(userId ? [or(eq(b.attackerId, userId), eq(b.defenderId, userId))] : []),
  )).orderBy(asc(b.createdAt)).limit(100);
  for (const f of late) {
    await db().transaction(async (tx) => {
      const locked = await lockFarms(tx, [f.attackerId, ...(f.defenderId ? [f.defenderId] : [])]);
      const farm = locked.get(f.attackerId)!;
      let state = settle(farm.state, now, rules).state;
      // A fight from before 0.3.0 has its full time from when it was first seen.
      if (state.battle?.id === f.id && state.battle.phase !== 'ended') return;
      const [mine] = await tx.update(b).set({ status: 'ended', result: 'lost', endedAt: new Date(now) })
        .where(and(eq(b.id, f.id), eq(b.status, 'active'))).returning({ id: b.id });
      // Another request was first.
      if (!mine) return;
      const defender = f.defenderId ? locked.get(f.defenderId) : undefined;
      if (defender) {
        const p = applyPvpResult(state, defender.state, { won: false, alreadyPaidToday: false }, now, rules);
        state = p.attacker;
        await rewardDefender(tx, defender, p.defender, now);
      }
      const saved = await saveFarm(tx, farm, state, now);
      await announce(tx, f.attackerId, { type: 'farm', rev: saved.rev });
    });
  }
}

export async function startFight(user: User, input: StartInput, now: number): Promise<FightReply> {
  await endLateFights(now, user.id);
  let defender: { id: string; displayName: string } | null = null;
  if (input.opponent === 'player') {
    if (!input.opponentId) throw new ApiError(400, 'invalid', 'opponentId');
    if (input.opponentId === user.id) throw refused({ code: 'opponentNotAllowed', detail: 'self' });
    const [d] = await db().select({ id: schema.users.id, displayName: schema.users.displayName })
      .from(schema.users).where(eq(schema.users.id, input.opponentId)).limit(1);
    if (!d) throw notFound('player');
    defender = d;
  }
  // The defender's garden as it is now; the fight keeps this copy.
  const team = defender ? teamSnapshot((await readFarms([defender.id], now)).get(defender.id)!.state, rules) : [];
  const opponent: OpponentSpec = defender
    ? { kind: 'player', userId: defender.id, displayName: defender.displayName, team }
    : { kind: 'bot' };

  return db().transaction(async (tx) => {
    const farm = await lockFarm(tx, user.id);
    let state = farm.state;
    // A finished fight still kept in the farm is put away first.
    if (state.battle?.phase === 'ended') {
      const closed = apply(state, { type: 'battleClose' }, ctx(now));
      if (!closed.error) state = closed.state;
    }
    const left = state.battle;
    const r = apply(state, { type: 'battleStart', mode: input.mode, opponent, ...(input.aiLevel ? { aiLevel: input.aiLevel } : {}) }, ctx(now));
    if (r.error) throw refused(r.error.code === 'invalid' && r.error.detail === 'emptyOpponent' ? { code: 'noTeam', detail: 'opponent' } : r.error);
    // A practice fight that the player had left ends without a result.
    if (left) await tx.update(schema.battles).set({ status: 'ended', endedAt: new Date(now) }).where(eq(schema.battles.id, left.id));
    const saved = await saveFarm(tx, farm, r.state, now);
    const b = saved.state.battle!;
    await tx.insert(schema.battles).values({
      id: b.id, attackerId: user.id, defenderId: defender?.id ?? null, mode: b.mode, opponent: b.opponent,
      day: b.day ?? dayOf(saved.state, now), status: 'active', createdAt: new Date(now),
    });
    return { battle: fightForPlayer(b), events: r.events };
  });
}

/** A turn, or giving up. `step` is how many turns the page had seen: a turn that another device played first is refused. */
export async function playFight(
  user: User, battleId: string, step: { type: 'battleAct'; action: BattleAction; step?: number } | { type: 'battleForfeit' }, now: number,
): Promise<FightReply> {
  await endLateFights(now, user.id);
  const [row] = await db().select().from(schema.battles)
    .where(and(eq(schema.battles.id, battleId), eq(schema.battles.attackerId, user.id))).limit(1);
  if (!row) throw notFound('battle');
  const [defenderUser] = row.defenderId
    ? await db().select({ displayName: schema.users.displayName }).from(schema.users).where(eq(schema.users.id, row.defenderId)).limit(1)
    : [];

  return db().transaction(async (tx) => {
    // Both farms, in id order: the defender's changes if this turn ends a real fight.
    const locked = await lockFarms(tx, [user.id, ...(row.defenderId ? [row.defenderId] : [])]);
    const farm = locked.get(user.id);
    if (!farm) throw notFound('farm');
    if (farm.state.battle?.id !== battleId) throw refused({ code: row.status === 'ended' ? 'battleOver' : 'noBattle' });
    const expDayBefore = farm.state.battles.expDay;
    const r = apply(farm.state, step, ctx(now));
    if (r.error) throw refused(r.error);

    let state = r.state;
    let events = r.events;
    const b = state.battle!;
    if (b.phase === 'ended') {
      let stolen = 0;
      let points = 0;
      let rewardDay: string | null = null;
      const defender = row.defenderId ? locked.get(row.defenderId) : undefined;
      if (b.mode === 'real' && row.defenderId && defender) {
        // The day it started, whenever it ends.
        const day = row.day;
        const [paid] = await tx.select({ id: schema.battles.id }).from(schema.battles).where(and(
          eq(schema.battles.attackerId, user.id), eq(schema.battles.defenderId, row.defenderId), eq(schema.battles.rewardDay, day),
        )).limit(1);
        const won = b.result === 'won';
        const p = applyPvpResult(state, defender.state, { won, alreadyPaidToday: !!paid }, now, rules);
        state = p.attacker;
        stolen = p.stolen;
        points = p.points;
        if (points > 0) rewardDay = day;
        const exp = rules.battle.exp;
        const firstWinExp = state.battles.expDay !== expDayBefore && exp.kind === 'firstWinOfDay' ? exp.amount : 0;
        events = [...events, {
          type: 'pvpResult', opponentId: row.defenderId, opponentName: b.opponentName ?? defenderUser?.displayName ?? '',
          won, points, stolen, firstWinExp,
        }];
        await rewardDefender(tx, defender, p.defender, now);
      }
      await tx.update(schema.battles).set({
        status: 'ended', result: b.result, stolen, points, rewardDay, endedAt: new Date(now),
      }).where(eq(schema.battles.id, battleId));
    }
    const saved = await saveFarm(tx, farm, state, now);
    return { battle: fightForPlayer(saved.state.battle!), events };
  });
}

/**
 * The player's fight: the one to come back to, or the last one, ended, until they start another. That tells a page how a
 * fight ended when the answer to its last turn got lost, and that one ran out of time (`expired`).
 */
export async function currentFight(user: User, now: number): Promise<BattleState | null> {
  await endLateFights(now, user.id);
  const b = (await readFarms([user.id], now)).get(user.id)?.state.battle;
  return b ? fightForPlayer(b) : null;
}
