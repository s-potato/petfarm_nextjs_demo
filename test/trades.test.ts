import { describe, expect, it } from 'vitest';
import type { FarmState, TradeOfferView } from '@petfarm/core';
import type { Player } from './api';
import { T0, api, editFarm, farmOf, giveChickens, newPlayer } from './api';

const owns = (s: FarmState, id: string) => s.chickens.some((c) => c.id === id && c.ownerId === s.userId);
const offer = (p: Player, body: unknown) => api<TradeOfferView>('POST', '/v1/trades', { token: p.token, body, now: T0 });
const step = (p: Player, id: string, what: string, body?: unknown) => api<TradeOfferView>('POST', `/v1/trades/${id}/${what}`, { token: p.token, body, now: T0 });

describe('trades', () => {
  it('a direct offer: the invited player sees it with names, accepts, and the chickens change farms', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const [a] = await giveChickens(ana, [5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');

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
    // The offered chicken is held for the offer.
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)!.lockedByOfferId).toBe(made.body.id);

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
    expect((await step(ana, made.body.id, 'reject-counter')).body.status).toBe('OPEN');
    expect((await step(loser.p, made.body.id, 'counter', { chickenId: loser.id })).body.status).toBe('COUNTER_PROPOSED');
    const done = await step(ana, made.body.id, 'accept-counter');
    expect(done.body.status).toBe('COMPLETED');
    expect(owns(await farmOf(ana), loser.id)).toBe(true);
    expect(owns(await farmOf(loser.p), a)).toBe(true);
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
    expect((await step(ana, made.body.id, 'cancel')).body.status).toBe('CANCELLED');
    expect((await farmOf(ana)).chickens.find((c) => c.id === a)!.lockedByOfferId).toBeNull();
    expect((await api('GET', '/v1/trades', { token: bo.token, now: T0 })).body).toEqual([]);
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
