import { describe, expect, it } from 'vitest';
import type { OpponentSummary, RankingRow } from '@petfarm/core';
import { DAY, HOUR, T0, api, checkIn, editFarm, farmOf, giveChickens, newPlayer, warmEgg } from './api';
import { playOut, pvp } from './fight';

interface Rankings {
  top: RankingRow[];
  me: RankingRow | null;
}

const PRIVATE = /"(genes|training|friendship|basket|feathers|wallet)"/;

describe('rankings', () => {
  it('ranks by total level and by fight points; equal values share a place; 0 is not ranked', async () => {
    const ana = await newPlayer(T0);
    const bo = await newPlayer(T0 + 1);
    const cy = await newPlayer(T0 + 2);
    const di = await newPlayer(T0 + 3);
    await giveChickens(ana, [5, 5], 'cat');
    await giveChickens(bo, [10], 'dog');
    await giveChickens(cy, [3], 'pig');

    const level = await api<Rankings>('GET', '/v1/rankings?by=level', { token: cy.token, now: T0 });
    expect(level.status).toBe(200);
    expect(level.body.top.map((r) => [r.displayName, r.value, r.rank])).toEqual([
      [ana.displayName, 10, 1], [bo.displayName, 10, 1], [cy.displayName, 3, 3],
    ]);
    expect(level.body.me).toEqual({ userId: cy.userId, displayName: cy.displayName, value: 3, rank: 3, wins: 0, losses: 0 });
    expect((await api<Rankings>('GET', '/v1/rankings?by=level', { token: di.token, now: T0 })).body.me).toBeNull();

    await editFarm(bo, (s) => { s.battles.points = 2; });
    await editFarm(cy, (s) => { Object.assign(s.battles, { points: 5, wins: 7, losses: 4 }); });
    const battle = await api<Rankings>('GET', '/v1/rankings?by=battle', { token: bo.token, now: T0 });
    expect(battle.body.top.map((r) => [r.userId, r.value, r.rank])).toEqual([[cy.userId, 5, 1], [bo.userId, 2, 2]]);
    // Fights won and lost come along.
    expect(battle.body.top[0]).toMatchObject({ wins: 7, losses: 4 });
    expect(battle.body.me).toMatchObject({ userId: bo.userId, rank: 2, wins: 0, losses: 0 });
    expect((await api<Rankings>('GET', '/v1/rankings?by=battle', { token: ana.token, now: T0 })).body.me).toBeNull();

    expect((await api('GET', '/v1/rankings?by=wealth', { token: ana.token, now: T0 })).status).toBe(400);
    expect((await api('GET', '/v1/rankings', { now: T0 })).status).toBe(401);
  });

  it('counts the deaths of players who are away before ranking', async () => {
    const ana = await newPlayer();
    const dee = await newPlayer();
    const [c] = await giveChickens(dee, [7], 'tiger');
    await editFarm(dee, (s) => { s.chickens.find((x) => x.id === c)!.care = 25; });
    const before = await api<Rankings>('GET', '/v1/rankings?by=level', { token: ana.token, now: T0 });
    expect(before.body.top.map((r) => r.userId)).toEqual([dee.userId]);

    // Dee doesn't come back; two deadlines pass with no check-in.
    const later = T0 + 2 * DAY;
    const after = await api<Rankings>('GET', '/v1/rankings?by=level', { token: ana.token, now: later });
    expect(after.body.top).toEqual([]);
    const s = await farmOf(dee, later);
    expect(s.chickens.find((x) => x.id === c)!.status).toBe('dead');
  });
});

describe('opponents', () => {
  it('lists other players with a team who checked in on time lately, and whom the player has beaten today', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const cy = await newPlayer();
    const di = await newPlayer();
    await giveChickens(ana, [9, 9, 9], 'dragon');
    await giveChickens(bo, [4], 'cat');
    await giveChickens(cy, [4], 'cat');
    // Bo checks in on time; Cy late; Di never, and has no chickens.
    await warmEgg(bo);
    expect((await checkIn(bo, T0)).body.onTime).toBe(true);
    expect((await checkIn(cy, T0 + 2 * HOUR)).body.onTime).toBe(false);
    await checkIn(ana, T0);

    const now = T0 + 3 * HOUR;
    const list = await api<OpponentSummary[]>('GET', '/v1/players', { token: ana.token, now });
    expect(list.status).toBe(200);
    expect(list.body.map((o) => o.userId)).toEqual([bo.userId]);
    expect(list.body[0]).toMatchObject({ displayName: bo.displayName, wins: 0, losses: 0, paidToday: false });
    // The hatched chick and the cat.
    expect(list.body[0]!.team).toHaveLength(2);
    expect(list.body[0]!.totalLevel).toBe(list.body[0]!.team.reduce((n, c) => n + c.level, 0));
    expect(JSON.stringify(list.body)).not.toMatch(PRIVATE);
    expect(list.body.some((o) => o.userId === di.userId || o.userId === cy.userId)).toBe(false);

    const won = await playOut(ana, (await pvp(ana, bo, now)).body.battle, now);
    expect(won.battle.result).toBe('won');
    const again = await api<OpponentSummary[]>('GET', '/v1/players', { token: ana.token, now });
    expect(again.body[0]).toMatchObject({ userId: bo.userId, losses: 1, paidToday: true });
  });
});

describe('garden visits', () => {
  it('shows the slot, garden, team, record and ranks, and nothing private', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const ids = await giveChickens(bo, [6, 4], 'dog');
    await editFarm(bo, (s) => { s.feathers.basket = 5; s.battles.wins = 3; });

    const r = await api('GET', `/v1/players/${bo.userId}/garden`, { token: ana.token, now: T0 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ displayName: bo.displayName, wins: 3, losses: 0, totalLevel: 10, battlePoints: 0, ranks: { level: 1, battle: null } });
    expect(r.body.garden.map((c: { id: string }) => c.id)).toEqual(ids);
    expect(r.body.garden[0]).toMatchObject({ speciesId: 'dog', level: 6, care: 100 });
    expect(r.body.team).toEqual(ids);
    expect(JSON.stringify(r.body)).not.toMatch(PRIVATE);
  });

  it('answers 404 for a player who does not exist, and 401 without a token', async () => {
    const ana = await newPlayer();
    expect((await api('GET', `/v1/players/${crypto.randomUUID()}/garden`, { token: ana.token, now: T0 })).status).toBe(404);
    expect((await api('GET', '/v1/players/not-a-player/garden', { token: ana.token, now: T0 })).status).toBe(404);
    expect((await api('GET', `/v1/players/${ana.userId}/garden`, { now: T0 })).status).toBe(401);
    expect((await api('POST', '/v1/trades/not-an-offer/accept', { token: ana.token, now: T0 })).status).toBe(404);
  });
});
