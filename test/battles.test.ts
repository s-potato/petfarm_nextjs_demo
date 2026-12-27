import { describe, expect, it } from 'vitest';
import type { BattleState, FarmEvent } from '@petfarm/core';
import { MOVES, activeOf, legalActions } from '@petfarm/core';
import { DAY, HOUR, T0, api, checkIn, editFarm, farmOf, giveChickens, leaks, newPlayer, savedFarm } from './api';
import type { Player } from './api';
import { current, forfeit, pick, playOut, pvp, start, turn, withFightRules } from './fight';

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

  it('practice is against the bot only, unless the rules allow players', async () => {
    const { ana, bo } = await pair();
    const r = await start(ana, { mode: 'practice', opponent: 'player', opponentId: bo.userId });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('opponentNotAllowed');
  });

  it("practice against a player's garden, where it is on: no daily count, no rewards, no news for them", async () => {
    const { ana, bo } = await pair();
    const anaBefore = await farmOf(ana);
    const boBefore = (await api('GET', '/v1/farm', { token: bo.token, now: T0 })).body;
    await withFightRules((b) => { b.practice.opponents = ['bot', 'player']; }, async () => {
      const r = await start(ana, { mode: 'practice', opponent: 'player', opponentId: bo.userId });
      expect(r.status).toBe(200);
      expect(r.body.battle).toMatchObject({ mode: 'practice', opponent: 'player', opponentId: bo.userId });
      const end = await playOut(ana, r.body.battle);
      expect(end.battle.result).toBe('won');
      expect(end.events.some((e) => e.type === 'pvpResult')).toBe(false);
    });
    const anaAfter = await farmOf(ana);
    expect(anaAfter.battles).toEqual(anaBefore.battles);
    expect(anaAfter.feathers).toEqual(anaBefore.feathers);
    // The defender's farm is as it was, and they hear nothing of it.
    const boAfter = (await api('GET', '/v1/farm', { token: bo.token, now: T0 })).body;
    expect(boAfter.rev).toBe(boBefore.rev);
    expect(boAfter.state.feathers).toEqual(boBefore.state.feathers);
    expect((await api('GET', '/v1/inbox', { token: bo.token, now: T0 })).body).toEqual({ entries: [], unseen: 0 });
    // All 10 real fights are still there, and Bo wasn't fought for real today.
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

    // Bo can't be fought again today, and the refusal costs nothing.
    const refused = await pvp(ana, bo);
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('foughtToday');
    expect((await farmOf(ana)).battles).toMatchObject({ realUsed: 1 });
    // Where the rules allow it, a second win the same day pays nothing.
    await withFightRules((b) => { b.real.oncePerOpponentPerDay = false; }, async () => {
      const again = await playOut(ana, (await pvp(ana, bo)).body.battle);
      expect(again.battle.result).toBe('won');
      expect(again.events).toContainEqual(expect.objectContaining({ type: 'pvpResult', won: true, points: 0, stolen: 0, firstWinExp: 0 }));
    });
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
    const foes = [bo];
    for (let i = 0; i < 10; i++) {
      const p = await newPlayer();
      await giveChickens(p, [1], 'chicken');
      foes.push(p);
    }
    for (const foe of foes.slice(0, 10)) {
      const s = await pvp(ana, foe);
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      // Giving up is a fight against them too.
      expect((await forfeit(ana, s.body.battle.id)).status).toBe(200);
    }
    const eleventh = await pvp(ana, foes[10]!);
    expect(eleventh.status).toBe(422);
    expect(eleventh.body.error.code).toBe('dailyLimit');
    expect((await start(ana, { mode: 'practice', opponent: 'bot' })).status).toBe(200);
    // 07:30 the next morning in Ho Chi Minh City.
    const tomorrow = T0 + 24 * 3600_000;
    expect((await pvp(ana, bo, tomorrow)).status).toBe(200);
  });

  it('one real fight at a time; current returns it, and how it ended until the next one', async () => {
    const { ana, bo } = await pair();
    expect(await current(ana)).toBeNull();
    const s = await pvp(ana, bo);
    expect(await current(ana)).toEqual(s.body.battle);
    for (const again of [await pvp(ana, bo), await start(ana, { mode: 'practice', opponent: 'bot' })]) {
      expect([again.status, again.body.error.code]).toEqual([422, 'battleActive']);
    }
    // Someone else's fight is not found.
    expect((await turn(bo, s.body.battle.id, { type: 'move', move: 'body_bump' })).status).toBe(404);
    const { battle } = await playOut(ana, s.body.battle);
    expect(await current(ana)).toEqual(battle);
    const next = await start(ana, { mode: 'practice', opponent: 'bot' });
    expect((await current(ana))!.id).toBe(next.body.battle.id);
  });

  it('a practice fight that the player left makes way for the next fight', async () => {
    const { ana, bo } = await pair();
    const left = (await start(ana, { mode: 'practice', opponent: 'bot' })).body.battle;
    // It has no time limit of its own.
    expect((await current(ana, T0 + 3 * DAY))!.phase).toBe('choose');
    const s = await pvp(ana, bo);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect((await turn(ana, left.id, pick(left))).body.error.code).toBe('battleOver');
    expect((await savedFarm(ana)).battles).toMatchObject({ wins: 0, losses: 0, realUsed: 1 });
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
    // An answer about a new move is a known action, but nothing was asked.
    const answer = await turn(ana, s.body.battle.id, { type: 'learn', replace: null });
    expect(answer.status).toBe(422);
    expect(answer.body.error.code).toBe('invalidAction');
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

describe('leaving a fight and coming back', () => {
  /** One turn never ends this one. */
  async function pair() {
    const [ana, bo] = [await newPlayer(), await newPlayer()];
    await giveChickens(ana, [9, 9, 9], 'dragon');
    await giveChickens(bo, [1, 1, 1], 'chicken');
    await editFarm(bo, (s) => { s.feathers.basket = 3; });
    return { ana, bo };
  }
  /** What the server keeps of the fight, next to what its player gets. */
  const kept = async (p: Player) => (await savedFarm(p)).battle!;
  const inboxOf = async (p: Player, now: number) => (await api('GET', '/v1/inbox', { token: p.token, now })).body;

  it('goes on where it was, whatever the farm did meanwhile', async () => {
    const { ana, bo } = await pair();
    const s = (await pvp(ana, bo)).body.battle;
    const b = (await turn(ana, s.id, pick(s), T0, 0)).body.battle;
    expect((await checkIn(ana, T0 + HOUR)).status).toBe(200);
    const fighting = s.player.team[0]!.ref!;
    await editFarm(ana, (f) => { f.feathers.wallet = 10; }, T0 + HOUR);
    const act = (action: object) => api('POST', '/v1/farm/actions', { token: ana.token, body: { action }, now: T0 + HOUR });
    expect((await act({ type: 'train', chickenId: fighting, stat: 'atk', points: 5 })).status).toBe(200);
    expect(await current(ana, T0 + 23 * HOUR)).toEqual(b);
    // It can't be traded away until the fight is over.
    const offer = () => api('POST', '/v1/trades', { token: ana.token, body: { kind: 'open', chickenId: fighting, requestedSpeciesId: null }, now: T0 + 2 * HOUR });
    expect((await offer()).body.error.code).toBe('inFight');
    expect((await playOut(ana, b, T0 + 2 * HOUR)).battle.result).toBe('won');
    expect((await offer()).status).toBe(200);
  });

  it('a turn played on another device first is refused, and nothing is played twice', async () => {
    const { ana, bo } = await pair();
    const s = (await pvp(ana, bo)).body.battle;
    const both = await Promise.all([turn(ana, s.id, pick(s), T0, 0), turn(ana, s.id, pick(s), T0, 0)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(both.find((r) => r.status === 422)!.body.error.code).toBe('turnOutdated');
    expect((await current(ana))!.history).toHaveLength(1);
    // Without the number (an integration that doesn't send it) nothing is checked.
    const b = (await current(ana))!;
    if (b.phase !== 'ended') expect((await turn(ana, s.id, pick(b))).status).toBe(200);
  });

  it('is lost 24 hours after it started: the defender gets the win and the news, once', async () => {
    const { ana, bo } = await pair();
    const s = (await pvp(ana, bo)).body.battle;
    expect(s.expiresAt).toBe(T0 + DAY);
    await turn(ana, s.id, pick(s), T0 + HOUR);
    expect((await farmOf(ana, T0 + DAY - 1)).battles).toMatchObject({ losses: 0 });

    const late = T0 + DAY + HOUR;
    // Everything a page asks for at once when it opens.
    const [farm, cur] = await Promise.all([
      farmOf(ana, late), current(ana, late), inboxOf(ana, late), api('GET', '/v1/players', { token: ana.token, now: late }),
      api('GET', '/v1/rankings?by=level', { token: bo.token, now: late }), farmOf(bo, late),
    ]);
    expect(farm.battles).toMatchObject({ wins: 0, losses: 1, points: 0 });
    expect(cur).toMatchObject({ id: s.id, phase: 'ended', result: 'lost', forfeited: true, expired: true });
    expect((await farmOf(bo, late)).battles).toMatchObject({ wins: 1, losses: 0 });
    expect((await farmOf(bo, late)).feathers.basket).toBeGreaterThanOrEqual(3);
    expect(await inboxOf(bo, late)).toMatchObject({
      unseen: 1, entries: [{ battleId: s.id, result: 'won', feathersTaken: 0, attacker: { displayName: ana.displayName } }],
    });
    for (const r of [await turn(ana, s.id, pick(s), late), await forfeit(ana, s.id, late)]) {
      expect([r.status, r.body.error.code]).toEqual([422, 'battleExpired']);
    }
    expect((await pvp(ana, bo, late)).status).toBe(200);
    expect((await savedFarm(ana)).battles).toMatchObject({ losses: 1 });
  });

  it('is lost too when the player never comes back: the defender finds out when they open their news', async () => {
    const { ana, bo } = await pair();
    await pvp(ana, bo);
    expect(await inboxOf(bo, T0 + 23 * HOUR)).toEqual({ entries: [], unseen: 0 });
    expect(await inboxOf(bo, T0 + 2 * DAY)).toMatchObject({ unseen: 1, entries: [{ result: 'won' }] });
    expect((await farmOf(bo, T0 + 2 * DAY)).battles).toMatchObject({ wins: 1 });
  });

  it('is written down after something else brought the farm up to now', async () => {
    const { ana, bo } = await pair();
    await pvp(ana, bo);
    // A check-in from the outside system ends the fight in the farm.
    expect((await checkIn(ana, T0 + 2 * DAY)).status).toBe(200);
    expect(await kept(ana)).toMatchObject({ phase: 'ended', expired: true });
    expect(await inboxOf(bo, T0 + 2 * DAY)).toMatchObject({ unseen: 1 });
    expect((await savedFarm(ana)).battles).toMatchObject({ losses: 1 });
  });

  it('has no time limit where the rules say so', async () => {
    const { ana, bo } = await pair();
    await withFightRules((b) => { b.real.finishWithinHours = null; }, async () => {
      const s = (await pvp(ana, bo)).body.battle;
      expect(s.expiresAt).toBeNull();
      expect(await current(ana, T0 + 30 * DAY)).toEqual(s);
    });
  });

  it('counts for the day it started: a won fight kept for tomorrow earns no second first win', async () => {
    const { ana, bo } = await pair();
    const cy = await newPlayer();
    await giveChickens(cy, [1], 'chicken');
    const day = T0 + 15 * HOUR; // 22:30
    const firstWins = (events: FarmEvent[]) => events.flatMap((e) => (e.type === 'pvpResult' ? [e.firstWinExp] : []));
    expect(firstWins((await playOut(ana, (await pvp(ana, cy, day)).body.battle, day)).events)).toEqual([1]);
    const s = (await pvp(ana, bo, day)).body.battle;
    const next = T0 + 18 * HOUR; // 01:30 the next day
    const end = await playOut(ana, s, next);
    expect(end.battle.result).toBe('won');
    expect(firstWins(end.events)).toEqual([0]);
    // The reward of that day is taken, today's isn't.
    const today = await playOut(ana, (await pvp(ana, bo, next)).body.battle, next);
    expect(today.events).toContainEqual(expect.objectContaining({ type: 'pvpResult', won: true, points: 1, firstWinExp: 1 }));
  });

  it('a fight that 0.2.0 left unfinished goes on, with its full time from now', async () => {
    const { ana, bo } = await pair();
    const s = (await pvp(ana, bo)).body.battle;
    await editFarm(ana, (f) => {
      const { day: _d, expiresAt: _e, ...b } = f.battle!;
      const old = (side: BattleState['player']) => ({
        active: side.active[0], team: side.team.map(({ passive: _p, friendship: _f, effects: _x, ...x }) => ({
          ...x, v: { confusion: 0, flinch: false, protect: false, protectStreak: 0, drowsy: 0, charging: null, recharge: null, lockIn: null, perched: false },
        })),
      });
      f.battle = { ...b, v: 1, player: old(b.player), foe: old(b.foe) } as unknown as BattleState;
    });
    const later = T0 + 5 * DAY;
    const back = (await farmOf(ana, later)).battle!;
    expect(back).toMatchObject({ v: 2, id: s.id, phase: 'choose', expiresAt: later + DAY, player: { active: [0] } });
    // Its time is kept, not given again at every look.
    expect((await farmOf(ana, later + HOUR)).battle!.expiresAt).toBe(later + DAY);
    expect((await turn(ana, s.id, pick(back), later + HOUR, 0)).status).toBe(200);
    expect((await farmOf(ana, later + 2 * DAY)).battles).toMatchObject({ losses: 1 });
    expect((await farmOf(bo, later + 2 * DAY)).battles).toMatchObject({ wins: 1 });
  });
});

describe('what a player can read', () => {
  it('no answer tells the seed, a foe that is not out yet, or how long a sleep lasts', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    await giveChickens(ana, [5, 5], 'cat');
    await giveChickens(bo, [5, 5, 5], 'dragon');
    const s = (await pvp(ana, bo)).body.battle;
    await editFarm(ana, (f) => {
      for (const side of [f.battle!.player, f.battle!.foe]) {
        Object.assign(side.team[0]!, { status: 'sleep', sleepTurns: 3, effects: { confusion: { turns: 4 } } });
      }
    });
    // The check itself finds them in the fight as the server keeps it.
    const whole = await savedFarm(ana);
    expect(leaks(whole)).toEqual(expect.arrayContaining([
      '/battle: seed', '/battle: sleepTurns', '/battle: confusion turns', '/battle: numbers of foe 0', '/battle: foe 1, not out yet', '/battle: foe 2, not out yet',
    ]));
    // `api` runs the check on each of these.
    const act = (action: object) => api('POST', '/v1/farm/actions', { token: ana.token, body: { action }, now: T0 });
    const fights = [
      (await farmOf(ana)).battle!, (await current(ana))!, (await act({ type: 'collectFeathers' })).body.state.battle,
      (await act({ type: 'newEgg' })).body.state.battle, (await act({ type: 'battleForfeit' })).body.state.battle,
      (await turn(ana, s.id, pick(s))).body.battle, (await forfeit(ana, s.id)).body.battle,
    ];
    for (const b of fights) {
      expect(b.id).toBe(s.id);
      expect(b.foe.team.map((f: { hidden?: true }) => !!f.hidden)).toEqual([false, true, true]);
      expect(leaks({ battle: b })).toEqual([]);
    }
    expect(activeOf(fights[0]!, 'player')).toMatchObject({ status: 'sleep', effects: { confusion: {} } });
  });

  it("the page can't ask for an easier fight against a player", async () => {
    const { ana, bo } = await pair();
    const r = await start(ana, { mode: 'real', opponent: 'player', opponentId: bo.userId, aiLevel: 'easy' });
    expect(r.status).toBe(200);
    expect((await savedFarm(ana)).battle!.aiLevel).toBeUndefined();
  });
});
