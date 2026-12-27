// Online trade. Each step locks the offer, then the farms taking part (in user id order), and runs the
// matching @petfarm/core function, which checks every rule (alive, owned, not in another offer, not in
// the care slot).
import { randomUUID } from 'node:crypto';
import type {
  Chicken, FarmState, Farms, OfferRequest, PublicChicken, TradeOffer, TradeOfferView, TradeParty, TradePartner, TradeResult,
} from '@petfarm/core';
import {
  acceptCounter, acceptDirect, cancelOffer, counterOffer, createOffer, declineOffer, publicChicken, staleOffers,
} from '@petfarm/core/server';
import { and, desc, eq, gt, inArray, ne, or } from 'drizzle-orm';
import type { User } from './auth';
import { db, schema } from './db';
import type { Tx } from './db';
import { EVERYONE, announce } from './events';
import { lockFarm, lockFarms, readFarms, saveFarm } from './farms';
import type { Farm } from './farms';
import { ApiError, notFound, refused } from './http';
import { rules } from './rules';

const LIVE: TradeOffer['status'][] = ['OPEN', 'COUNTER_PROPOSED'];
/** Finished offers stay listed this long, so players see how they ended. */
const KEEP_FINISHED_MS = 7 * 24 * 3600_000;

export type TradeStep = 'accept' | 'decline' | 'counter' | 'accept-counter' | 'reject-counter' | 'cancel';
export const TRADE_STEPS: readonly TradeStep[] = ['accept', 'decline', 'counter', 'accept-counter', 'reject-counter', 'cancel'];

// ---------------------------------------------------------------- views

async function namesOf(ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (want.length === 0) return new Map();
  const rows = await db().select({ id: schema.users.id, name: schema.users.displayName }).from(schema.users).where(inArray(schema.users.id, want));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** A chicken as the offer shows it, wherever it lives now (it may have changed farms, or left them). */
function publicOf(id: string | null, farms: Iterable<FarmState>): PublicChicken | null {
  if (!id) return null;
  for (const f of farms) {
    const c = f.chickens.find((x) => x.id === id);
    if (c) return publicChicken(c, rules);
    const gone = f.tradedAway?.find((t) => t.id === id);
    if (gone) {
      return {
        id, speciesId: gone.speciesId, nickname: gone.nickname, level: gone.level, care: 0, stage: 'adult', status: 'alive',
        gender: gone.gender, rareColor: gone.rareColor,
      };
    }
  }
  return { id, speciesId: null, nickname: null, level: 1, care: 0, stage: 'egg', status: 'dead', gender: null, rareColor: false };
}

function viewOf(o: TradeOffer, farms: Map<string, FarmState>, names: Map<string, string>): TradeOfferView {
  const party = (userId: string | null): TradeParty | null => (userId ? { userId, displayName: names.get(userId) ?? '?' } : null);
  const all = [...farms.values()];
  return {
    ...o,
    creator: party(o.creatorId)!,
    target: party(o.targetId),
    responder: party(o.responderId),
    offered: publicOf(o.offeredChickenId, all)!,
    requested: publicOf(o.requestedChickenId, all),
    counter: publicOf(o.counterChickenId, all),
  };
}

const partiesOf = (o: TradeOffer): string[] => [o.creatorId, o.targetId, o.responderId].filter((x): x is string => !!x);

async function views(offers: TradeOffer[], now: number): Promise<TradeOfferView[]> {
  const ids = offers.flatMap(partiesOf);
  const [farms, names] = await Promise.all([readFarms(ids, now), namesOf(ids)]);
  const states = new Map([...farms].map(([k, f]) => [k, f.state]));
  return offers.map((o) => viewOf(o, states, names));
}

/** Living chickens outside the slot and free of offers: what a player can trade. */
const tradeable = (s: FarmState): Chicken[] =>
  s.chickens.filter((c) => c.status === 'alive' && c.speciesId && (c.location === 'garden' || c.location === 'storage') && !c.lockedByOfferId);

// ---------------------------------------------------------------- reading

/** Offers that concern the player: theirs, ones sent to them or answered by them, and other players' open offers. */
export async function listOffers(user: User, now: number): Promise<TradeOfferView[]> {
  const t = schema.tradeOffers;
  const mine = or(eq(t.creatorId, user.id), eq(t.targetId, user.id), eq(t.responderId, user.id));
  const rows = await db().select({ offer: t.offer, updatedAt: t.updatedAt }).from(t).where(or(
    and(mine, or(inArray(t.status, LIVE), gt(t.updatedAt, new Date(now - KEEP_FINISHED_MS)))),
    and(eq(t.kind, 'open'), eq(t.status, 'OPEN'), ne(t.creatorId, user.id)),
  )).orderBy(desc(t.createdAt)).limit(100);
  // Offers from before 0.3.0 don't know when they ended: that was their last change.
  let offers = rows.map(({ offer: o, updatedAt }) => (LIVE.includes(o.status) ? o : { closedAt: o.completedAt ?? updatedAt.getTime(), ...o }));

  // Offers that can't complete any more (a chicken died, or went to the care slot): cancel them.
  const live = offers.filter((o) => LIVE.includes(o.status));
  const farms = await readFarms(live.flatMap(partiesOf), now);
  const stale = staleOffers(live, Object.fromEntries([...farms].map(([k, f]) => [k, f.state])));
  if (stale.length) {
    const cancelled = new Map<string, TradeOffer>();
    for (const o of stale) {
      const c = await cancelStale(o.id, now);
      if (c) cancelled.set(c.id, c);
    }
    offers = offers.map((o) => cancelled.get(o.id) ?? o)
      .filter((o) => o.creatorId === user.id || o.targetId === user.id || o.responderId === user.id || o.status === 'OPEN');
  }
  return views(offers, now);
}

/** Players to invite directly: recently active, with chickens they could trade. */
export async function listPartners(user: User, now: number): Promise<TradePartner[]> {
  const f = schema.farms;
  const rows = await db().select({ id: schema.users.id, name: schema.users.displayName })
    .from(f).innerJoin(schema.users, eq(schema.users.id, f.userId))
    .where(and(ne(f.userId, user.id), gt(f.updatedAt, new Date(now - KEEP_FINISHED_MS))))
    .orderBy(desc(f.updatedAt)).limit(30);
  const farms = await readFarms(rows.map((r) => r.id), now);
  return rows
    .map((r) => {
      const s = farms.get(r.id)?.state;
      return { userId: r.id, displayName: r.name, chickens: s ? tradeable(s).map((c) => publicChicken(c, rules)) : [] };
    })
    .filter((p) => p.chickens.length > 0);
}

/** One player to invite (found by search, or visited), with the chickens they could trade. */
export async function partnerOf(user: User, userId: string, now: number): Promise<TradePartner> {
  if (userId === user.id) throw notFound('player');
  const [u] = await db().select({ name: schema.users.displayName }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  const s = u ? (await readFarms([userId], now)).get(userId)?.state : undefined;
  if (!u || !s) throw notFound('player');
  return { userId, displayName: u.name, chickens: tradeable(s).map((c) => publicChicken(c, rules)) };
}

// ---------------------------------------------------------------- changing

async function saveAll(tx: Tx, locked: Map<string, Farm>, r: TradeResult, now: number): Promise<Map<string, Farm>> {
  const out = new Map<string, Farm>();
  for (const [id, state] of Object.entries(r.farms)) {
    const farm = locked.get(id);
    if (farm && state !== farm.state) out.set(id, await saveFarm(tx, farm, state, now));
  }
  return out;
}

async function writeOffer(tx: Tx, o: TradeOffer, now: number): Promise<void> {
  await tx.update(schema.tradeOffers)
    .set({ status: o.status, responderId: o.responderId, offer: o, updatedAt: new Date(now) })
    .where(eq(schema.tradeOffers.id, o.id));
}

async function lockOffer(tx: Tx, offerId: string): Promise<TradeOffer> {
  const [row] = await tx.select({ offer: schema.tradeOffers.offer }).from(schema.tradeOffers)
    .where(eq(schema.tradeOffers.id, offerId)).for('update');
  if (!row) throw notFound('offer');
  return row.offer;
}

/** Cancels an offer that can no longer complete (as its creator would). Null when it changed meanwhile. */
async function cancelStale(offerId: string, now: number): Promise<TradeOffer | null> {
  return db().transaction(async (tx) => {
    const o = await lockOffer(tx, offerId);
    if (!LIVE.includes(o.status)) return null;
    const locked = await lockFarms(tx, partiesOf(o));
    const r = cancelOffer(o, o.creatorId, Object.fromEntries([...locked].map(([k, f]) => [k, f.state])), 'cancel', now);
    if (r.error) return null;
    await saveAll(tx, locked, r, now);
    await writeOffer(tx, r.offer, now);
    for (const id of partiesOf(o)) await announce(tx, id, { type: 'trades' });
    if (o.kind === 'open') await announce(tx, EVERYONE, { type: 'trades' });
    return r.offer;
  });
}

export async function makeOffer(user: User, req: OfferRequest, now: number): Promise<TradeOfferView> {
  if (req.kind === 'direct') {
    if (req.targetId === user.id) throw refused({ code: 'invalid', detail: 'self' });
    const [target] = await db().select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, req.targetId)).limit(1);
    if (!target) throw notFound('player');
  }
  const offer = await db().transaction(async (tx) => {
    const farm = await lockFarm(tx, user.id);
    const r = createOffer(farm.state, { ...req, id: randomUUID() }, now, rules);
    if (r.error) throw refused(r.error);
    await saveAll(tx, new Map([[user.id, farm]]), r, now);
    const o = r.offer;
    await tx.insert(schema.tradeOffers).values({
      id: o.id, kind: o.kind, status: o.status, creatorId: o.creatorId, targetId: o.targetId, responderId: o.responderId,
      offer: o, createdAt: new Date(now), updatedAt: new Date(now),
    });
    await announce(tx, o.kind === 'direct' ? o.targetId! : EVERYONE, { type: 'trades' });
    return o;
  });
  return (await views([offer], now))[0]!;
}

/** One step of an offer, by the player allowed to take it. */
export async function stepOffer(user: User, offerId: string, step: TradeStep, chickenId: string | undefined, now: number): Promise<TradeOfferView> {
  const done = await db().transaction(async (tx) => {
    const o = await lockOffer(tx, offerId);
    const parties = [...partiesOf(o), ...(step === 'counter' ? [user.id] : [])];
    const locked = await lockFarms(tx, parties);
    const state = (id: string | null): FarmState => {
      const f = id ? locked.get(id) : undefined;
      if (!f) throw notFound('farm');
      return f.state;
    };
    const all: Farms = Object.fromEntries([...locked].map(([k, f]) => [k, f.state]));
    const notAllowed = () => refused({ code: 'invalid', detail: 'notAllowed' });
    let r: TradeResult;
    switch (step) {
      case 'accept':
        if (user.id !== o.targetId) throw notAllowed();
        r = acceptDirect(o, state(o.creatorId), state(o.targetId), now, rules);
        break;
      case 'decline':
        r = declineOffer(o, user.id, all, now);
        break;
      case 'counter':
        if (!chickenId) throw new ApiError(400, 'invalid', 'chickenId');
        r = counterOffer(o, state(user.id), chickenId, now, rules);
        break;
      case 'accept-counter':
        if (user.id !== o.creatorId) throw notAllowed();
        r = acceptCounter(o, state(o.creatorId), state(o.responderId), now, rules);
        break;
      case 'reject-counter':
        if (user.id !== o.creatorId) throw notAllowed();
        r = cancelOffer(o, user.id, all, 'rejectCounter', now);
        break;
      case 'cancel':
        r = cancelOffer(o, user.id, all, 'cancel', now);
        break;
    }
    if (r.error) throw refused(r.error);
    const saved = await saveAll(tx, locked, r, now);
    await writeOffer(tx, r.offer, now);
    // Tell the others: the offer changed; on a completed trade their farm did too.
    for (const id of new Set([...partiesOf(o), ...partiesOf(r.offer)])) {
      if (id === user.id) continue;
      await announce(tx, id, { type: 'trades' });
      const f = saved.get(id);
      if (f && r.offer.status === 'COMPLETED') await announce(tx, id, { type: 'farm', rev: f.rev });
    }
    if (o.kind === 'open' && (o.status === 'OPEN') !== (r.offer.status === 'OPEN')) await announce(tx, EVERYONE, { type: 'trades' });
    return r.offer;
  });
  return (await views([done], now))[0]!;
}
