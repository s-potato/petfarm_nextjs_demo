// The sample players of development (src/server/dev/seed.ts).
import { describe, expect, it } from 'vitest';
import type { FarmState, TradeOfferView } from '@petfarm/core';
import { SPECIES_LIST, canRename, slotChicken, stageOf } from '@petfarm/core';
import { checkinStatus } from '@petfarm/core/server';
import { eq } from 'drizzle-orm';
import { SAMPLES } from '@/server/dev/accounts';
import { seed, seedAllowed } from '@/server/dev/seed';
import { db, schema } from '@/server/db';
import { rules } from '@/server/rules';
import type { Player } from './api';
import { HOUR, api, checkIn, editFarm, farmOf, giveChickens, newPlayer } from './api';
import { current, playOut, pvp, start } from './fight';

const as = (key: string): Player => {
  const s = SAMPLES.find((x) => x.key === key)!;
  return { token: s.token, userId: s.id, checkinId: s.checkinId, displayName: s.name };
};
const status = (s: FarmState, now: number) => checkinStatus(s, rules, now).status;
const slotStage = (s: FarmState) => { const c = slotChicken(s); return c && stageOf(c, rules); };
const alive = (s: FarmState) => s.chickens.filter((c) => c.status === 'alive' && c.speciesId);
const offersOf = async (key: string, now: number) => (await api<TradeOfferView[]>('GET', '/v1/trades', { token: as(key).token, now })).body;

// Home time is UTC+7. The hour decides which check-ins of today are already in.
const HOURS: [string, number][] = [
  ['07:30', Date.UTC(2026, 11, 26, 0, 30)], ['00:03', Date.UTC(2026, 11, 25, 17, 3)], ['08:10', Date.UTC(2026, 11, 26, 1, 10)],
  ['23:57', Date.UTC(2026, 11, 26, 16, 57)], ['new year', Date.UTC(2026, 11, 31, 18, 0)],
];
const NOW = Date.UTC(2026, 11, 26, 8, 20); // 15:20

describe('sample players', () => {
  it.each(HOURS)('stand as described, made at %s', async (_, now) => {
    expect((await seed(now)).players).toBe(SAMPLES.length);
    const farm = (key: string) => farmOf(as(key), now);

    const minh = await farm('minh');
    expect(minh.chickens.filter((c) => c.location === 'garden' || c.location === 'slot')).toHaveLength(rules.limits.gardenSize);
    expect(alive(minh).length).toBeGreaterThanOrEqual(14);
    expect(minh.chickens.filter((c) => c.pendingMoves.length)).toHaveLength(2);
    expect(minh.chickens.filter((c) => !canRename(minh, c)).map((c) => c.nickname)).toEqual(['Bông']);
    const news = (await api('GET', '/v1/inbox', { token: as('minh').token, now })).body;
    expect(news.unseen).toBe(3);
    expect(news.entries.map((e: { result: string; feathersTaken: number }) => [e.result, e.feathersTaken > 0]))
      .toEqual([['won', false], ['lost', false], ['lost', true], ['won', false], ['lost', true]]);
    expect((await offersOf('minh', now)).filter((o) => o.creatorId === as('minh').userId || o.targetId === as('minh').userId || o.responderId === as('minh').userId)
      .map((o) => o.status).sort()).toEqual(['CANCELLED', 'COMPLETED', 'COUNTER_PROPOSED', 'COUNTER_PROPOSED', 'DECLINED', 'DECLINED', 'OPEN', 'OPEN', 'OPEN', 'OPEN']);

    const thu = await farm('thu');
    expect(new Set(alive(thu).map((c) => c.speciesId)).size).toBe(SPECIES_LIST.length);
    expect(new Set(alive(thu).map((c) => c.level)).size).toBe(10);
    expect(thu.chickens.filter((c) => c.status === 'dead')).toHaveLength(2);

    for (const [key, incubation] of [['tan', 0], ['nua', 1], ['ap', 2]] as const) expect(slotChicken(await farm(key)), key).toMatchObject({ status: 'egg', incubation });
    expect(slotChicken(await farm('matga'))?.care).toBe(25);
    expect(slotChicken(await farm('vuamat'))).toMatchObject({ status: 'dead', nickname: 'Mít' });
    expect((await farm('dang')).battle).toMatchObject({ phase: 'choose', expiresAt: now + 23.8 * HOUR });
    expect((await farm('bo')).battle).toMatchObject({ phase: 'ended', result: 'lost', expired: true });
    expect((await farm('bo')).battles.losses).toBe(4);
    expect((await api('GET', '/v1/inbox', { token: as('bao').token, now })).body.entries).toMatchObject([
      { result: 'won', attacker: { displayName: 'Bỏ Quên Trận' } },
    ]);
    expect((await farm('alex')).locale).toBe('en');
    // On time whatever the hour: each of these is waiting for its check-in.
    for (const key of ['tan', 'nua', 'ap', 'lon', 'matga', 'chuoi', 'dai']) expect(status(await farm(key), now), key).toBe('waiting');
    expect(status(await farm('tre'), now)).toBe('missed');
    expect(slotChicken(await farm('tre'))?.care).toBe(75);
  });

  it('do what their description says next', async () => {
    await seed(NOW);
    const soon = NOW + 60_000;
    const after = async (key: string) => {
      expect((await checkIn(as(key), soon)).body, key).toMatchObject({ onTime: true });
      return farmOf(as(key), soon);
    };
    expect(slotChicken(await after('tan'))).toMatchObject({ status: 'egg', incubation: 1 });
    expect(slotChicken(await after('nua'))).toMatchObject({ status: 'egg', incubation: 2 });
    const before = alive(await farmOf(as('ap'), NOW)).length;
    expect(alive(await after('ap'))).toHaveLength(before + 1);
    expect(slotStage(await farmOf(as('lon'), NOW))).toBe('teen');
    const lon = await after('lon');
    expect(slotStage(lon)).toBe('adult');
    expect(slotChicken(lon)).toMatchObject({ level: 7, pendingMoves: [expect.any(String)] });
    expect(slotChicken(await after('chuoi'))?.care).toBe(75);
    expect(slotChicken(await after('dai'))?.care).toBe(100);
    // Not checked in before the deadline.
    expect((await farmOf(as('matga'), NOW + HOUR)).chickens.find((c) => c.nickname === 'Ủn Ỉn')?.status).toBe('dead');

    // The easy win: the whole team goes up a level and asks about its new moves.
    const cap = as('cap');
    const levels = new Map(alive(await farmOf(cap, soon)).map((c) => [c.id, c.level]));
    const won = await playOut(cap, (await pvp(cap, as('mo'), soon)).body.battle, soon);
    expect(won.battle.result).toBe('won');
    for (const c of alive(await farmOf(cap, soon))) expect([c.level, c.pendingMoves.length]).toEqual([levels.get(c.id)! + 1, 1]);

    expect((await pvp(as('het'), as('mo'), soon)).status).toBe(422);
    expect((await start(as('dang'), { mode: 'real', opponent: 'player', opponentId: as('mo').userId }, soon)).status).toBe(422);
    // The fight this one left goes on.
    const dang = as('dang');
    const left = (await current(dang, soon))!;
    expect(left.opponentName).toBe(as('bao').displayName);
    await playOut(dang, left, soon);
    const news = (await api('GET', '/v1/inbox', { token: as('bao').token, now: soon })).body.entries as { attacker: { displayName: string } }[];
    expect(news.map((e) => e.attacker.displayName).sort()).toEqual(['Bỏ Quên Trận', 'Đang Chọi Dở']);
    const names = async (q: string) => (await api('GET', `/v1/players${q}`, { token: as('minh').token, now: soon })).body.map((p: Player) => p.displayName);
    expect(await names('')).not.toContain('Đi Vắng');
    expect(await names(`?q=${encodeURIComponent('Đi Vắng')}`)).toEqual(['Đi Vắng']);
    // Every offer waiting for Minh Anh can be taken.
    for (const o of await offersOf('minh', soon)) {
      const step = o.status === 'OPEN' && o.targetId === as('minh').userId ? 'accept' : o.status === 'COUNTER_PROPOSED' && o.creatorId === as('minh').userId ? 'accept-counter' : null;
      if (step) expect((await api('POST', `/v1/trades/${o.id}/${step}`, { token: as('minh').token, now: soon })).body.status).toBe('COMPLETED');
    }
  });

  it('are put back by a second run, which leaves other players alone', async () => {
    await seed(NOW);
    const me = await newPlayer(NOW);
    const [a, , c] = await giveChickens(me, [5, 5, 5], undefined, NOW);
    await editFarm(me, (s) => { s.feathers.wallet = 7; }, NOW);
    const minh = as('minh');
    const wanted = alive(await farmOf(minh, NOW)).find((x) => x.location === 'storage')!;
    const offer = async (body: unknown) => (await api<TradeOfferView>('POST', '/v1/trades', { token: me.token, body, now: NOW })).body;
    const direct = await offer({ kind: 'direct', chickenId: a, targetId: minh.userId, requestedChickenId: wanted.id });
    expect(direct.status).toBe('OPEN');
    // Dì Năm takes any chicken.
    const open = (await offersOf('minh', NOW)).find((o) => o.creatorId === as('nam').userId)!;
    expect((await api('POST', `/v1/trades/${open.id}/counter`, { token: me.token, body: { chickenId: c }, now: NOW })).status).toBe(200);
    const fight = (await pvp(me, as('gio'), NOW)).body.battle;
    expect(fight.phase).not.toBe('ended');
    const revs = async () => new Map((await db().select({ id: schema.farms.userId, rev: schema.farms.rev }).from(schema.farms)).map((r) => [r.id, r.rev]));
    const old = await revs();

    // Two at once: one run.
    const later = NOW + HOUR;
    const [x, y] = await Promise.all([seed(later), seed(later)]);
    expect(x).toBe(y);
    expect(await db().$count(schema.users)).toBe(SAMPLES.length + 1);
    const now = await revs();
    for (const s of SAMPLES) expect(now.get(s.id), s.key).toBeGreaterThan(old.get(s.id)!);
    expect((await api('GET', '/v1/session', { token: minh.token, now: later })).status).toBe(200);

    const mine = await farmOf(me, later);
    expect(mine.battle).toBeNull();
    expect(mine.feathers.wallet).toBe(7);
    expect(alive(mine)).toHaveLength(3);
    expect(mine.chickens.map((x) => x.lockedByOfferId)).toEqual(mine.chickens.map(() => null));
    expect(await db().$count(schema.tradeOffers)).toBe(x.offers);
    // Days off once, whatever the number of runs.
    const days = await db().select().from(schema.daysOff);
    expect(days.map((d) => d.day).sort()).toEqual(['2026-12-29', '2027-01-01']);
  });

  it('leaves an imported day off as it is', async () => {
    await db().insert(schema.daysOff).values({ day: '2027-01-01', name: 'Ours' });
    await seed(NOW);
    expect((await db().select().from(schema.daysOff).where(eq(schema.daysOff.day, '2027-01-01')))[0]?.name).toBe('Ours');
  });

  it('are never made in production or in a database elsewhere', () => {
    const url = (host: string) => `postgres://u:p@${host}:5432/x`;
    expect(seedAllowed({ NODE_ENV: 'development', DATABASE_URL: url('localhost') })).toBe(true);
    expect(seedAllowed({ NODE_ENV: 'development', DATABASE_URL: url('127.0.0.2') })).toBe(true);
    expect(seedAllowed({ NODE_ENV: 'production', DATABASE_URL: url('localhost') })).toBe(false);
    expect(seedAllowed({ NODE_ENV: 'development', DATABASE_URL: url('db.example.com') })).toBe(false);
    expect(seedAllowed({ NODE_ENV: 'development', DATABASE_URL: url('127.0.0.1.example.com') })).toBe(false);
    expect(seedAllowed({ NODE_ENV: 'development' })).toBe(false);
  });
});
