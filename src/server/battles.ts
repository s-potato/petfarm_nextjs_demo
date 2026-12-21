// Fights. A fight runs inside the attacker's farm (FarmState.battle) through @petfarm/core's reducer,
// which counts the day's real fights, gives EXP and keeps the record. Against a player, both teams
// are the gardens when the fight starts; the defender's side is played by the bot AI. When a real fight
// against a player ends, the rewards go to both farms (applyPvpResult), and the defender hears of it.
import type { BattleAction, BattleState, FarmEvent, OpponentSpec } from '@petfarm/core';
import { applyPvpResult, apply, teamSnapshot } from '@petfarm/core/server';
import { and, eq } from 'drizzle-orm';
import type { User } from './auth';
import { db, schema } from './db';
import { announce } from './events';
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

export async function startFight(user: User, input: StartInput, now: number): Promise<FightReply> {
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
    const r = apply(state, { type: 'battleStart', mode: input.mode, opponent, ...(input.aiLevel ? { aiLevel: input.aiLevel } : {}) }, ctx(now));
    if (r.error) throw refused(r.error.code === 'invalid' && r.error.detail === 'emptyOpponent' ? { code: 'noTeam', detail: 'opponent' } : r.error);
    const saved = await saveFarm(tx, farm, r.state, now);
    const b = saved.state.battle!;
    await tx.insert(schema.battles).values({
      id: b.id, attackerId: user.id, defenderId: defender?.id ?? null, mode: b.mode, opponent: b.opponent,
      day: dayOf(saved.state, now), status: 'active', createdAt: new Date(now),
    });
    return { battle: b, events: r.events };
  });
}

/** A turn, or giving up. */
export async function playFight(
  user: User, battleId: string, step: { type: 'battleAct'; action: BattleAction } | { type: 'battleForfeit' }, now: number,
): Promise<FightReply> {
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
        const day = dayOf(state, now);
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
        const savedDefender = await saveFarm(tx, defender, p.defender, now);
        await announce(tx, row.defenderId, { type: 'farm', rev: savedDefender.rev });
        await announce(tx, row.defenderId, { type: 'inbox' });
      }
      await tx.update(schema.battles).set({
        status: 'ended', result: b.result, stolen, points, rewardDay, endedAt: new Date(now),
      }).where(eq(schema.battles.id, battleId));
    }
    const saved = await saveFarm(tx, farm, state, now);
    return { battle: saved.state.battle!, events };
  });
}

/** The player's unfinished fight, if any (to pick it up after a reload). */
export async function currentFight(user: User, now: number): Promise<BattleState | null> {
  const b = (await readFarms([user.id], now)).get(user.id)?.state.battle;
  return b && b.phase !== 'ended' ? b : null;
}
