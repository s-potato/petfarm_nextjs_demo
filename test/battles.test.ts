import { describe, expect, it } from 'vitest';
import type { BattleState } from '@petfarm/core';
import { MOVES, legalActions } from '@petfarm/core';
import { T0, api, editFarm, farmOf, giveChickens, newPlayer } from './api';
import { forfeit, playOut, pvp, start, turn } from './fight';

/** A strong attacker and a weak defender with feathers in the basket. */
async function pair(basket = 3) {
  const ana = await newPlayer();
  const bo = await newPlayer();
  await giveChickens(ana, [9, 9, 9], 'dragon');
  await giveChickens(bo, [1], 'chicken');
  await editFarm(bo, (s) => { s.feathers.basket = basket; });
  return { ana, bo };
}

describe('fights', () => {
  it('practice against the bot changes nothing outside the fight', async () => {
    const ana = await newPlayer();
    await giveChickens(ana, [5, 5], 'cat');
    const before = await farmOf(ana);
    const r = await start(ana, { mode: 'practice', opponent: 'bot' });
    expect(r.status).toBe(200);
    expect(r.body.battle).toMatchObject({ mode: 'practice', opponent: 'bot', phase: 'choose' });
    await playOut(ana, r.body.battle);
    const after = await farmOf(ana);
    expect(after.battles).toEqual(before.battles);
    expect(after.feathers).toEqual(before.feathers);
    expect(after.chickens.map((c) => [c.id, c.level, c.exp])).toEqual(before.chickens.map((c) => [c.id, c.level, c.exp]));
  });

  it("practice against a player's garden: no daily count, no rewards, no news for them", async () => {
    const { ana, bo } = await pair();
    const anaBefore = await farmOf(ana);
    const boBefore = (await api('GET', '/v1/farm', { token: bo.token, now: T0 })).body;
    const r = await start(ana, { mode: 'practice', opponent: 'player', opponentId: bo.userId });
    expect(r.status).toBe(200);
    expect(r.body.battle).toMatchObject({ mode: 'practice', opponent: 'player', opponentId: bo.userId });
    const end = await playOut(ana, r.body.battle);
    expect(end.battle.result).toBe('won');
    expect(end.events.some((e) => e.type === 'pvpResult')).toBe(false);
    const anaAfter = await farmOf(ana);
    expect(anaAfter.battles).toEqual(anaBefore.battles);
    expect(anaAfter.feathers).toEqual(anaBefore.feathers);
    // The defender's farm is as it was, and they hear nothing of it.
    const boAfter = (await api('GET', '/v1/farm', { token: bo.token, now: T0 })).body;
    expect(boAfter.rev).toBe(boBefore.rev);
    expect(boAfter.state.feathers).toEqual(boBefore.state.feathers);
    expect((await api('GET', '/v1/inbox', { token: bo.token, now: T0 })).body).toEqual({ entries: [], unseen: 0 });
    // All 10 real fights are still there.
    expect((await pvp(ana, bo)).status).toBe(200);
  });

  it('refuses a real fight against the bot, a fight against yourself, and an unknown player', async () => {
    const ana = await newPlayer();
    await giveChickens(ana, [5], 'cat');
    const bot = await start(ana, { mode: 'real', opponent: 'bot' });
    expect(bot.status).toBe(422);
    expect(bot.body.error.code).toBe('opponentNotAllowed');
    expect((await pvp(ana, ana)).body.error.code).toBe('opponentNotAllowed');
    const ghost = await start(ana, { mode: 'real', opponent: 'player', opponentId: crypto.randomUUID() });
    expect(ghost.status).toBe(404);
  });

  it('refuses a fight against a player with no garden', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    await giveChickens(ana, [5], 'cat');
    const r = await pvp(ana, bo);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('noTeam');
  });

  it('a PvP win steals a feather, scores a point, gives the first win of the day its EXP, and tells the defender', async () => {
    const { ana, bo } = await pair(3);
    const team = (await farmOf(ana)).chickens.filter((c) => c.location === 'garden');
    const s = await pvp(ana, bo);
    expect(s.status).toBe(200);
    expect(s.body.battle).toMatchObject({ mode: 'real', opponent: 'player', opponentId: bo.userId, opponentName: bo.displayName });

    const { battle, events } = await playOut(ana, s.body.battle);
    expect(battle.result).toBe('won');
    expect(events).toContainEqual({ type: 'pvpResult', opponentId: bo.userId, opponentName: bo.displayName, won: true, points: 1, stolen: 1, firstWinExp: 1 });

    const fa = await farmOf(ana);
    const fb = await farmOf(bo);
    expect(fa.feathers.wallet).toBe(1);
    expect(fb.feathers.basket).toBe(2);
    expect(fa.battles).toMatchObject({ wins: 1, losses: 0, points: 1, realUsed: 1 });
    expect(fb.battles).toMatchObject({ wins: 0, losses: 1 });
    for (const c of team) expect(fa.chickens.find((x) => x.id === c.id)!.exp).toBe(c.exp + 1);

    // Bo hears of it.
    const inbox = await api('GET', '/v1/inbox', { token: bo.token, now: T0 });
    expect(inbox.body.unseen).toBe(1);
    expect(inbox.body.entries).toEqual([expect.objectContaining({
      battleId: battle.id, attacker: { userId: ana.userId, displayName: ana.displayName }, result: 'lost', feathersTaken: 1, seen: false,
    })]);
    expect((await api('POST', '/v1/inbox/seen', { token: bo.token, now: T0 + 1000 })).status).toBe(204);
    expect((await api('GET', '/v1/inbox', { token: bo.token, now: T0 + 1000 })).body.unseen).toBe(0);

    // A second win against Bo the same day pays nothing.
    const again = await playOut(ana, (await pvp(ana, bo)).body.battle);
    expect(again.battle.result).toBe('won');
    expect(again.events).toContainEqual(expect.objectContaining({ type: 'pvpResult', won: true, points: 0, stolen: 0, firstWinExp: 0 }));
    const fa2 = await farmOf(ana);
    expect(fa2.battles).toMatchObject({ wins: 2, points: 1, realUsed: 2 });
    expect(fa2.feathers.wallet).toBe(1);
    expect((await farmOf(bo)).feathers.basket).toBe(2);
  });

  it('a lost or abandoned PvP fight costs the attacker nothing and the defender records a win', async () => {
    const { ana, bo } = await pair(3);
    const s = await pvp(ana, bo);
    const r = await forfeit(ana, s.body.battle.id);
    expect(r.status).toBe(200);
    expect(r.body.battle).toMatchObject({ phase: 'ended', result: 'lost', forfeited: true });
    expect(r.body.events).toContainEqual(expect.objectContaining({ type: 'pvpResult', won: false, points: 0, stolen: 0 }));
    expect((await farmOf(ana)).battles).toMatchObject({ wins: 0, losses: 1, points: 0, realUsed: 1 });
    expect((await farmOf(bo)).battles).toMatchObject({ wins: 1, losses: 0 });
    expect((await farmOf(bo)).feathers.basket).toBe(3);
    // A finished fight takes no more turns.
    expect((await forfeit(ana, s.body.battle.id)).body.error.code).toBe('battleOver');
  });

  it('allows 10 real fights a day, then refuses; practice stays open, and the count resets the next day', async () => {
    const { ana, bo } = await pair(0);
    for (let i = 0; i < 10; i++) {
      const s = await pvp(ana, bo);
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      expect((await forfeit(ana, s.body.battle.id)).status).toBe(200);
    }
    const eleventh = await pvp(ana, bo);
    expect(eleventh.status).toBe(422);
    expect(eleventh.body.error.code).toBe('dailyLimit');
    expect((await start(ana, { mode: 'practice', opponent: 'bot' })).status).toBe(200);
    const cur = await api('GET', '/v1/battles/current', { token: ana.token, now: T0 });
    expect((await forfeit(ana, cur.body.battle.id)).status).toBe(200);

    // 07:30 the next morning in Ho Chi Minh City.
    const tomorrow = T0 + 24 * 3600_000;
    expect((await pvp(ana, bo, tomorrow)).status).toBe(200);
  });

  it('one fight at a time; current returns the unfinished fight, then null', async () => {
    const ana = await newPlayer();
    await giveChickens(ana, [5], 'cat');
    expect((await api('GET', '/v1/battles/current', { token: ana.token, now: T0 })).body).toEqual({ battle: null });
    const s = await start(ana, { mode: 'practice', opponent: 'bot' });
    const cur = await api<{ battle: BattleState }>('GET', '/v1/battles/current', { token: ana.token, now: T0 });
    expect(cur.body.battle.id).toBe(s.body.battle.id);
    const second = await start(ana, { mode: 'practice', opponent: 'bot' });
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('battleActive');
    await forfeit(ana, s.body.battle.id);
    expect((await api('GET', '/v1/battles/current', { token: ana.token, now: T0 })).body).toEqual({ battle: null });
    // Someone else's fight is not found.
    const bo = await newPlayer();
    expect((await turn(bo, s.body.battle.id, { type: 'move', move: 'body_bump' })).status).toBe(404);
  });

  it('refuses an illegal move without changing the fight', async () => {
    const ana = await newPlayer();
    await giveChickens(ana, [5], 'cat');
    const s = await start(ana, { mode: 'practice', opponent: 'bot' });
    const known = new Set(legalActions(s.body.battle).flatMap((a) => (a.type === 'move' ? [a.move] : [])));
    const foreign = Object.keys(MOVES).find((m) => !known.has(m))!;
    const r = await turn(ana, s.body.battle.id, { type: 'move', move: foreign });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('invalidAction');
    const cur = await api<{ battle: BattleState }>('GET', '/v1/battles/current', { token: ana.token, now: T0 });
    expect(cur.body.battle.turn).toBe(s.body.battle.turn);
    expect((await turn(ana, s.body.battle.id, { type: 'teleport' } as never)).status).toBe(400);
  });

  it('two attackers winning at once never take more feathers than the basket holds', async () => {
    const { ana, bo } = await pair(1);
    const cy = await newPlayer();
    await giveChickens(cy, [9, 9, 9], 'dragon');
    const [a, c] = await Promise.all([pvp(ana, bo), pvp(cy, bo)]);
    const [ra, rc] = await Promise.all([playOut(ana, a.body.battle), playOut(cy, c.body.battle)]);
    const stolen = [...ra.events, ...rc.events].reduce((n, e) => n + (e.type === 'pvpResult' ? e.stolen : 0), 0);
    expect(stolen).toBe(1);
    expect((await farmOf(bo)).feathers.basket).toBe(0);
    expect((await farmOf(ana)).feathers.wallet + (await farmOf(cy)).feathers.wallet).toBe(1);
    expect((await farmOf(bo)).battles.losses).toBe(2);
  });
});
