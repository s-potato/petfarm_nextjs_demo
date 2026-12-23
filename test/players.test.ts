import { describe, expect, it } from 'vitest';
import type { OpponentSummary, TradePartner } from '@petfarm/core';
import type { Player } from './api';
import { T0, api, giveChickens, newPlayer } from './api';

const search = async (p: Player, q: string) =>
  (await api<OpponentSummary[]>('GET', `/v1/players?q=${encodeURIComponent(q)}`, { token: p.token, now: T0 })).body;
const rename = (p: Player, displayName: string) => api('PATCH', '/v1/session', { token: p.token, body: { displayName } });

describe('finding players', () => {
  it('finds names containing the text in any case, or one exact Check-in ID; never the player asking', async () => {
    const me = await newPlayer();
    const ana = await newPlayer();
    const bo = await newPlayer();
    await rename(me, 'Hoa Mai');
    await rename(ana, 'Nông Trại Hoa');
    await rename(bo, 'Bò 50%_x');
    expect((await search(me, 'hoa')).map((p) => p.userId)).toEqual([ana.userId]);
    expect((await search(me, 'NÔNG TRẠI')).map((p) => p.userId)).toEqual([ana.userId]);
    // % and _ are plain letters here.
    expect((await search(me, '%_')).map((p) => p.userId)).toEqual([bo.userId]);
    expect((await search(me, '_')).map((p) => p.userId)).toEqual([bo.userId]);
    // A Check-in ID, in any case; part of one finds nothing.
    expect((await search(me, ana.checkinId.toLowerCase())).map((p) => p.userId)).toEqual([ana.userId]);
    expect(await search(me, ana.checkinId.slice(0, 5))).toEqual([]);
    expect(await search(me, me.checkinId)).toEqual([]);
    expect(await search(me, '   ')).toEqual([]);
  });

  it('answers at most 20, highest total level first, players without a team too', async () => {
    const me = await newPlayer();
    const others: Player[] = [];
    for (let i = 0; i < 22; i++) others.push(await newPlayer());
    const strong = others[7]!;
    await giveChickens(strong, [5, 5], 'cat');
    const found = await search(me, 'nông dân');
    expect(found).toHaveLength(20);
    expect(found[0]).toMatchObject({ userId: strong.userId, totalLevel: 10, wins: 0, losses: 0, paidToday: false });
    expect(found[0]!.team).toHaveLength(2);
    expect(found[1]!.team).toEqual([]);
    expect(found.some((p) => p.userId === me.userId)).toBe(false);
    // Without q: the opponents to fight (players with a team who checked in lately), as before.
    expect((await api('GET', '/v1/players', { token: me.token, now: T0 })).body).toEqual([]);
  });

  it('gives one trade partner by id, but not the player asking or someone unknown', async () => {
    const me = await newPlayer();
    const ana = await newPlayer();
    const [c1, c2] = await giveChickens(ana, [3, 4], 'cat');
    const r = await api<TradePartner>('GET', `/v1/trades/partners/${ana.userId}`, { token: me.token, now: T0 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ userId: ana.userId, displayName: ana.displayName });
    expect(r.body.chickens.map((c) => c.id).sort()).toEqual([c1, c2].sort());
    // Public views only: nothing a player can't see.
    expect(Object.keys(r.body.chickens[0]!)).not.toContain('genes');
    expect((await api('GET', `/v1/trades/partners/${me.userId}`, { token: me.token })).status).toBe(404);
    expect((await api('GET', `/v1/trades/partners/${crypto.randomUUID()}`, { token: me.token })).status).toBe(404);
    expect((await api('GET', '/v1/trades/partners/nobody', { token: me.token })).status).toBe(404);
    expect((await api('GET', `/v1/trades/partners/${ana.userId}`)).status).toBe(401);
  });
});
