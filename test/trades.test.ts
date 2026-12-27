import { describe, expect, it } from 'vitest';
import type { FarmState, TradeOfferView } from '@petfarm/core';
import { db, schema } from '@/server/db';
import type { Player } from './api';
import { T0, api, editFarm, farmOf, giveChickens, newPlayer } from './api';

const owns = (s: FarmState, id: string) => s.chickens.some((c) => c.id === id && c.ownerId === s.userId);
const offer = (p: Player, body: unknown) => api<TradeOfferView>('POST', '/v1/trades', { token: p.token, body, now: T0 });
const step = (p: Player, id: string, what: string, body?: unknown) => api<TradeOfferView>('POST', `/v1/trades/${id}/${what}`, { token: p.token, body, now: T0 });
const name = (p: Player, chickenId: string, nickname: string) =>
  api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'rename', chickenId, nickname } }, now: T0 });

describe('trades', () => {
  it('a direct offer: the invited player sees it with names, accepts, and the chickens change farms', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');
    expect((await name(ana, a, 'Mực')).status).toBe(200);

    // Ana finds Bo among the partners, with the chicken she wants.
    const partners = await api('GET', '/v1/trades/partners', { token: ana.token, now: T0 });
    expect(partners.body).toEqual([expect.objectContaining({ userId: bo.userId, displayName: bo.displayName })]);
    expect(partners.body[0].chickens.map((c: { id: string }) => c.id)).toEqual([b]);
    expect(JSON.stringify(partners.body)).not.toMatch(/genes|training|friendship/);

    const made = await offer(ana, { kind: 'direct', chickenId: a, targetId: bo.userId, requestedChickenId: b });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ status: 'OPEN', creator: { displayName: ana.displayName }, target: { displayName: bo.displayName } });
    expect(made.body.offered).toMatchObject({ id: a, speciesId: 'cat', level: 5 });
    expect(made.body.requested).toMatchObject({ id: b, speciesId: 'dog' });
    // The offered chicken waits in the barn, held for the offer. The one Ana asks for isn't.
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)).toMatchObject({ lockedByOfferId: made.body.id, location: 'storage' });
    expect((await farmOf(bo)).chickens.find((c) => c.id === b)).toMatchObject({ lockedByOfferId: null, location: 'garden' });

    const list = await api<TradeOfferView[]>('GET', '/v1/trades', { token: bo.token, now: T0 });
    expect(list.body.map((o) => o.id)).toEqual([made.body.id]);

    // Only Bo can accept.
    expect((await step(ana, made.body.id, 'accept')).status).toBe(422);
    const done = await step(bo, made.body.id, 'accept');
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('COMPLETED');
    const [fa, fb] = [await farmOf(ana), await farmOf(bo)];
    expect(owns(fa, b) && owns(fb, a)).toBe(true);
    expect(owns(fa, a) || owns(fb, b)).toBe(false);
    // The name came along, and Bo can't change it: Ana hatched this chicken.
    expect(fb.chickens.find((c) => c.id === a)!.nickname).toBe('Mực');
    const renamed = await name(bo, a, 'Than');
    expect(renamed.status).toBe(422);
    expect(renamed.body.error.code).toBe('notOriginalOwner');
    // The finished offer stays listed for both, showing the chickens where they are now.
    const after = await api<TradeOfferView[]>('GET', '/v1/trades', { token: ana.token, now: T0 });
    expect(after.body[0]).toMatchObject({ status: 'COMPLETED', offered: { id: a }, requested: { id: b } });
  });

  it('an open offer: two players answer at once and only one gets in; the creator takes the answer', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const cy = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [4], 'pig');
    const [c] = await giveChickens(cy, [4], 'pig');
    const made = await offer(ana, { kind: 'open', chickenId: a, requestedSpeciesId: 'pig' });
    // Others see Ana's open offer.
    expect((await api<TradeOfferView[]>('GET', '/v1/trades', { token: cy.token, now: T0 })).body.map((o) => o.id)).toEqual([made.body.id]);

    const answers = await Promise.all([step(bo, made.body.id, 'counter', { chickenId: b }), step(cy, made.body.id, 'counter', { chickenId: c })]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 422]);
    const winner = answers[0]!.status === 200 ? { p: bo, id: b } : { p: cy, id: c };
    const loser = winner.p === bo ? { p: cy, id: c } : { p: bo, id: b };
    // The losing answer's chicken was never held.
    expect((await farmOf(loser.p)).chickens.find((x) => x.id === loser.id)!.lockedByOfferId).toBeNull();

    // Only the creator decides; she rejects, the offer reopens, then she takes the next answer.
    expect((await step(winner.p, made.body.id, 'accept-counter')).status).toBe(422);
    const reopened = (await step(ana, made.body.id, 'reject-counter')).body;
    expect(reopened.status).toBe('OPEN');
    expect(reopened.closedAt).toBeUndefined();
    expect((await step(loser.p, made.body.id, 'counter', { chickenId: loser.id })).body.status).toBe('COUNTER_PROPOSED');
    const done = await step(ana, made.body.id, 'accept-counter');
    expect(done.body.status).toBe('COMPLETED');
    expect(owns(await farmOf(ana), loser.id)).toBe(true);
    expect(owns(await farmOf(loser.p), a)).toBe(true);
  });

  it('a chicken in an offer is out of the garden and locked until the offer ends, then stays in the barn', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a, a2] = await giveChickens(ana, [5, 5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');
    const act = (p: Player, action: unknown) => api('POST', '/v1/farm/actions', { token: p.token, body: { action }, now: T0 });
    const team = async (p: Player) => (await api('GET', `/v1/players/${p.userId}/garden`, { token: bo.token, now: T0 })).body.team as string[];
    const barn = { lockedByOfferId: null, location: 'storage' };
    expect(await team(ana)).toEqual([a, a2]);

    const made = await offer(ana, { kind: 'open', chickenId: a, requestedSpeciesId: null });
    const held = (await farmOf(ana)).chickens.find((c) => c.id === a)!;
    expect(held).toMatchObject({ lockedByOfferId: made.body.id, location: 'storage' });
    expect((await farmOf(ana)).order).toEqual([a2]);
    expect(await team(ana)).toEqual([a2]);
    for (const action of [
      { type: 'toGarden', chickenId: a }, { type: 'promote', chickenId: a }, { type: 'rename', chickenId: a, nickname: 'Mực' },
      { type: 'train', chickenId: a, stat: 'hp', points: 4 }, { type: 'setMoves', chickenId: a, moves: held.activeMoves.slice(0, 1) },
    ]) {
      const r = await act(ana, action);
      expect([r.status, r.body.error?.code], action.type).toEqual([422, 'inOffer']);
    }

    // The answer is held the same way; a rejected answer is free, in the barn.
    expect((await step(bo, made.body.id, 'counter', { chickenId: b })).status).toBe(200);
    expect((await farmOf(bo)).chickens.find((c) => c.id === b)).toMatchObject({ lockedByOfferId: made.body.id, location: 'storage' });
    expect((await act(bo, { type: 'toGarden', chickenId: b })).body.error.code).toBe('inOffer');
    expect((await step(ana, made.body.id, 'reject-counter')).status).toBe(200);
    expect((await farmOf(bo)).chickens.find((c) => c.id === b)).toMatchObject(barn);

    expect((await step(ana, made.body.id, 'cancel')).status).toBe(200);
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)).toMatchObject(barn);
    expect((await act(ana, { type: 'toGarden', chickenId: a })).status).toBe(200);
    expect(await team(ana)).toEqual([a2, a]);
  });

  it('refuses what the rules refuse: the wrong species, a chicken already offered, someone else cancelling', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [4], 'goat');
    const made = await offer(ana, { kind: 'open', chickenId: a, requestedSpeciesId: 'pig' });
    expect((await step(bo, made.body.id, 'counter', { chickenId: b })).body.error).toEqual({ code: 'invalid', detail: 'species' });
    const twice = await offer(ana, { kind: 'open', chickenId: a, requestedSpeciesId: null });
    expect(twice.status).toBe(422);
    expect(twice.body.error.code).toBe('inOffer');
    expect((await step(bo, made.body.id, 'cancel')).status).toBe(422);
    expect((await offer(ana, { kind: 'direct', chickenId: a, targetId: ana.userId, requestedChickenId: a })).body.error.detail).toBe('self');
    expect((await step(ana, made.body.id, 'shout')).status).toBe(404);
    expect((await step(ana, '00000000-0000-4000-8000-000000000000', 'cancel')).status).toBe(404);

    // The creator cancels: the chicken is free again, and others no longer see the offer.
    expect((await step(ana, made.body.id, 'cancel')).body).toMatchObject({ status: 'CANCELLED', closedAt: T0 });
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)!.lockedByOfferId).toBeNull();
    expect((await api('GET', '/v1/trades', { token: bo.token, now: T0 })).body).toEqual([]);
  });

  it('lists a chicken as traded away only while it is with someone else, also when it comes back through a third player', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const cy = await newPlayer();
    const [a, a2, a3] = await giveChickens(ana, [5, 5, 5], 'cat');
    const [b] = await giveChickens(bo, [5], 'dog');
    const [c] = await giveChickens(cy, [5], 'pig');
    const trade = async (from: Player, gives: string, to: Player, takes: string) => {
      const made = await offer(from, { kind: 'direct', chickenId: gives, targetId: to.userId, requestedChickenId: takes });
      expect((await step(to, made.body.id, 'accept')).body.status).toBe('COMPLETED');
    };
    const away = async (p: Player) => (await farmOf(p)).tradedAway.map((x) => x.id);
    await trade(ana, a, bo, b);
    expect(await away(ana)).toEqual([a]);
    // Straight back.
    await trade(bo, a, ana, a2);
    expect(await away(ana)).toEqual([a2]);
    expect(owns(await farmOf(ana), a)).toBe(true);
    // Away again, then back through Cy.
    await trade(ana, a, bo, a2);
    expect(await away(ana)).toEqual([a]);
    await trade(bo, a, cy, c);
    await trade(cy, a, ana, a3);
    expect(await away(ana)).toEqual([a3]);
    expect((await farmOf(ana)).chickens.filter((x) => x.id === a)).toHaveLength(1);
  });

  it('lists a finished offer for 7 days from when it ended, one from before 0.3.0 too', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');
    const made = await offer(ana, { kind: 'direct', chickenId: a, targetId: bo.userId, requestedChickenId: b });
    const HOUR = 3600_000;
    const ended = T0 + 30 * HOUR;
    const declined = await api<TradeOfferView>('POST', `/v1/trades/${made.body.id}/decline`, { token: bo.token, now: ended });
    expect(declined.body).toMatchObject({ status: 'DECLINED', closedAt: ended });
    const list = async (now: number) => (await api<TradeOfferView[]>('GET', '/v1/trades', { token: ana.token, now })).body.map((o) => [o.status, o.closedAt]);
    expect(await list(ended + 6 * 24 * HOUR)).toEqual([['DECLINED', ended]]);
    expect(await list(ended + 7 * 24 * HOUR + HOUR)).toEqual([]);
    // Saved without the time it ended: its last change says it.
    const { closedAt: _, ...old } = (await db().select().from(schema.tradeOffers))[0]!.offer;
    await db().update(schema.tradeOffers).set({ offer: old });
    expect(await list(ended + HOUR)).toEqual([['DECLINED', ended]]);
  });

  it("cancels an offer whose chicken can't be traded any more when the list is read", async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');
    const made = await offer(ana, { kind: 'direct', chickenId: a, targetId: bo.userId, requestedChickenId: b });
    // The chicken asked for dies.
    await editFarm(bo, (f) => {
      const c = f.chickens.find((x) => x.id === b)!;
      c.status = 'dead';
      c.care = 0;
    });
    const list = await api<TradeOfferView[]>('GET', '/v1/trades', { token: ana.token, now: T0 });
    expect(list.body.find((o) => o.id === made.body.id)?.status).toBe('CANCELLED');
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)!.lockedByOfferId).toBeNull();
  });
});
