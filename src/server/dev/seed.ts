// Sample data for development: 26 players in every state worth trying (see accounts.ts). Farms start two
// weeks back and are played forward with the server's own code: check-ins, fights and trades go through
// the same functions as real requests, only with earlier times. What can't be played (a level, a care
// value) is set with @petfarm/core/debug.
//
// Making it again resets the sample players and leaves everyone else alone.
import { randomUUID } from 'node:crypto';
import type { Chicken, FarmState, Gender, OfferRequest, Stage, TradeOffer } from '@petfarm/core';
import {
  MOVES, SPECIES_LIST, addDays, createFarm, dayKey, knownMoves, legalActions, seededRng, slotChicken, speciesOf, startOfDay, zonedInstant,
} from '@petfarm/core';
import type { DebugContext } from '@petfarm/core/debug';
import {
  debugSetEffect, debugSetStage, debugSetStatus, firstLevelOf, maxTraining, setFriendship, setLevel, setRealBattlesUsed, setSlotStage,
  spawnChickens, toggleRare,
} from '@petfarm/core/debug';
import { apply } from '@petfarm/core/server';
import { and, eq, inArray, notInArray, or } from 'drizzle-orm';
import type { User } from '../auth';
import { hashToken } from '../auth';
import { playFight, startFight } from '../battles';
import { recordCheckin } from '../checkins';
import { forgetDaysOff, importDaysOff, loadDaysOff } from '../daysOff';
import { db, schema } from '../db';
import { announce } from '../events';
import { insertFarm, lockFarm, lockFarms, saveFarm, settleLocked } from '../farms';
import { rules } from '../rules';
import { makeOffer, stepOffer } from '../trades';
import type { TradeStep } from '../trades';
import { HOME_ZONE, HOUR, LEAD, SAMPLES, SAMPLE_IDS, joinedAt, zoneOf } from './accounts';
import type { Sample } from './accounts';

const MINUTE = 60_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------- what each farm holds

interface Hen {
  species: string;
  level: number;
  where?: 'garden' | 'storage';
  /** How the trades below refer to it. */
  tag?: string;
  name?: string;
  gender?: Gender;
  rare?: boolean;
  care?: number;
  /** One EXP short of the next level. */
  almost?: boolean;
  /** Its newest move waits for a place. */
  waiting?: boolean;
  trained?: 'max' | 'some';
  /** Died this many days ago. */
  dead?: number;
}

interface Plan {
  /** In care. None: a new player, with an egg. */
  slot?: Hen;
  /** Checked in on each of the last days, this many, for a player with nothing but the egg. */
  warmed?: number;
  hens?: Hen[];
  /** Days without a check-in, counted back from today (1 = yesterday). */
  missed?: number[];
  today?: 'onTime' | 'late' | 'none';
  /** Last touches, on the farm as it is now. */
  finish?: (s: FarmState, slot: Chicken, ctx: DebugContext) => void;
}

const garden = (species: string, level: number, more: Partial<Hen> = {}): Hen => ({ species, level, where: 'garden', ...more });
const barn = (species: string, level: number, more: Partial<Hen> = {}): Hen => ({ species, level, where: 'storage', ...more });
const record = (s: FarmState, wins: number, losses: number, points: number): void => {
  Object.assign(s.battles, { wins, losses, points });
};

/** The collector's barn: every species not in their garden, at every level, some in the rare color. */
const collection = (): Hen[] => SPECIES_LIST.filter((sp) => !['alien', 'rainbow', 'angel'].includes(sp.id)).map((sp, i) => barn(sp.id, 1 + (i * 3) % 10, {
  tag: `thu-${sp.id}`, gender: i % 2 ? 'hen' : 'rooster', rare: i % 5 === 2, trained: i % 4 === 0 ? 'some' : undefined, care: [100, 75, 100, 50][i % 4],
}));

const PLANS: Record<string, Plan> = {
  minh: {
    slot: { species: 'dragon', level: 8, gender: 'hen', trained: 'some' },
    hens: [
      garden('tiger', 7, { gender: 'rooster', trained: 'some' }), garden('penguin', 9, { waiting: true, trained: 'max' }),
      barn('ghost', 6, { rare: true }), barn('duck', 4, { name: 'Hoàng Tử Gà Con Nắng', gender: 'rooster' }), barn('panda', 8, { gender: 'hen', rare: true }),
      barn('cat', 5, { waiting: true }), barn('horse', 5, { tag: 'minh-horse' }), barn('fish', 6, { tag: 'minh-fish' }), barn('snake', 4, { tag: 'minh-snake' }),
      barn('robot', 7, { tag: 'minh-robot' }), barn('pig', 10, { tag: 'minh-pig', trained: 'max' }), barn('goat', 2, { tag: 'minh-goat' }),
      barn('buffalo', 3, { tag: 'minh-buffalo' }), barn('mouse', 3, { tag: 'minh-mouse' }),
    ],
    finish: (s) => {
      s.feathers = { basket: 6, wallet: 30 };
      record(s, 23, 9, 17);
    },
  },
  thu: {
    slot: { species: 'alien', level: 9, trained: 'max' },
    hens: [
      garden('rainbow', 10, { rare: true, gender: 'hen', trained: 'max' }), garden('angel', 7, { gender: 'hen' }), ...collection(),
      barn('angel', 5, { tag: 'thu-gift', name: 'Bông', gender: 'hen' }), barn('cat', 6, { name: 'Mun', dead: 20 }), barn('duck', 3, { dead: 6 }),
    ],
    finish: (s) => {
      s.feathers = { basket: 3, wallet: 12 };
      record(s, 8, 6, 5);
    },
  },
  tan: { today: 'none' },
  nua: { today: 'none', warmed: 1 },
  ap: {
    slot: { species: 'dog', level: 5 },
    hens: [garden('eel', 6), garden('cow', 4)],
    today: 'none',
    // Cracked: one check-in more.
    finish: (s, _slot, ctx) => {
      setSlotStage(s, 'egg', ctx);
      slotChicken(s)!.incubation = ctx.rules.hatch.count - 1;
    },
  },
  lon: { slot: { species: 'cat', level: 6, almost: true, gender: 'rooster' }, hens: [garden('duck', 3)], today: 'none' },
  cap: { slot: { species: 'tiger', level: 6, almost: true }, hens: [garden('penguin', 8, { almost: true }), garden('snake', 5, { almost: true })] },
  matga: { slot: { species: 'pig', level: 5, care: 25, name: 'Ủn Ỉn' }, hens: [garden('goat', 3, { care: 25 }), barn('chicken', 2)], today: 'none' },
  vuamat: { slot: { species: 'mouse', level: 6, name: 'Mít' }, hens: [garden('duck', 5), barn('horse', 4)], missed: [1] },
  tre: { slot: { species: 'horse', level: 5 }, hens: [garden('fish', 4), barn('mouse', 2)], today: 'late' },
  chuoi: { slot: { species: 'panda', level: 7, care: 50, gender: 'hen' }, hens: [barn('chicken', 3)], missed: [3], today: 'none' },
  het: {
    slot: { species: 'devil', level: 7 },
    hens: [garden('robot', 7), garden('monkey', 6), barn('buffalo', 5)],
    finish: (s, _slot, ctx) => {
      s.feathers = { basket: 8, wallet: 60 };
      record(s, 15, 12, 11);
      setRealBattlesUsed(s, ctx.rules.battle.real.dailyLimit ?? 0, ctx);
    },
  },
  dang: { slot: { species: 'zombie', level: 7, trained: 'some' }, hens: [garden('cow', 7), garden('angel', 6)] },
  dai: {
    slot: { species: 'rainbow', level: 10, trained: 'max', care: 50, rare: true },
    hens: [garden('dragon', 10, { trained: 'max' }), garden('alien', 10, { trained: 'max' }), barn('devil', 10, { trained: 'max' })],
    today: 'none',
    finish: (s, slot, ctx) => {
      record(s, 61, 4, 42);
      // The next check-in fills it: full care again.
      slot.maxLevelPool = (ctx.rules.maxLevelPool?.expPerFill ?? 1) - 1;
    },
  },
  mo: { slot: { species: 'chicken', level: 1 }, finish: (s) => { s.feathers.basket = 5; record(s, 0, 14, 0); } },
  gio: { slot: { species: 'duck', level: 2 }, finish: (s) => { s.feathers.basket = 0; record(s, 1, 9, 1); } },
  alex: {
    slot: { species: 'penguin', level: 7, name: 'Sir Cluckington VIII', gender: 'rooster' },
    hens: [garden('rainbow', 6, { name: 'Wilhelmina Feathers!', gender: 'hen', rare: true }), garden('robot', 8), barn('cow', 5)],
    finish: (s) => { s.locale = 'en'; record(s, 7, 7, 5); },
  },
  bo: { slot: { species: 'chicken', level: 5 }, hens: [garden('pig', 4)], finish: (s) => record(s, 3, 4, 2) },
  lan: { slot: { species: 'panda', level: 7 }, hens: [garden('cat', 6), barn('rainbow', 3, { tag: 'lan-rainbow' })], finish: (s) => record(s, 6, 8, 4) },
  bao: {
    slot: { species: 'dog', level: 6 },
    hens: [garden('cow', 5), garden('eel', 7), barn('daumoi', 4, { tag: 'bao-daumoi' }), barn('monkey', 6, { tag: 'bao-monkey' }), barn('chicken', 3)],
    finish: (s) => record(s, 9, 7, 6),
  },
  tung: { slot: { species: 'robot', level: 5 }, hens: [garden('buffalo', 8), barn('chicken', 2, { tag: 'tung-chicken' })], finish: (s) => record(s, 4, 10, 2) },
  hoa: { slot: { species: 'fish', level: 8 }, hens: [garden('horse', 6), barn('devil', 4, { tag: 'hoa-devil' })], finish: (s) => record(s, 12, 5, 9) },
  khoa: { slot: { species: 'eel', level: 6 }, hens: [garden('tiger', 6), barn('dragon', 4, { tag: 'khoa-dragon' })], finish: (s) => record(s, 3, 3, 2) },
  hanh: { slot: { species: 'goat', level: 4 }, hens: [garden('ghost', 5), barn('alien', 2, { tag: 'hanh-alien' })], finish: (s) => record(s, 2, 6, 1) },
  nam: { slot: { species: 'buffalo', level: 3 }, hens: [barn('pig', 3, { tag: 'nam-pig' })], finish: (s) => record(s, 0, 2, 0) },
  long: {
    slot: { species: 'devil', level: 9, trained: 'max' },
    hens: [garden('ghost', 9, { trained: 'max' }), garden('tiger', 9, { trained: 'some' })],
    finish: (s) => record(s, 28, 13, 17),
  },
  vang: { slot: { species: 'snake', level: 5 }, hens: [garden('cat', 5), barn('goat', 4)], missed: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1], today: 'none' },
};

// ---------------------------------------------------------------- building a farm

const STAGES: readonly Stage[] = ['chick', 'teen', 'adult'];

/** Gives a chicken what its plan says, whatever the hatch rolled. */
function shape(s: FarmState, c: Chicken, hen: Hen, ctx: DebugContext, age: number): void {
  const species = speciesOf(rules, hen.species);
  const known = knownMoves(species, c.level);
  const four = rules.limits.activeMoves;
  if (hen.waiting && known.length <= four) throw new Error(`${hen.species} ${hen.level} has no move to wait`);
  c.activeMoves = hen.waiting ? known.slice(-four - 1, -1) : known.slice(-four);
  c.pendingMoves = hen.waiting ? known.slice(-1) : [];
  c.nickname = hen.name ?? null;
  if (hen.gender && c.gender) c.gender = hen.gender;
  if (c.rareColor !== !!hen.rare) toggleRare(s, c.id, ctx.now);
  if (hen.trained === 'max') maxTraining(s, c.id, rules);
  else if (hen.trained === 'some') c.training = { ...c.training, atk: 24, spa: 16, spe: 32 };
  setFriendship(s, c.id, 60 + hen.level * 15, rules);
  // Older chickens hatched earlier; the Book knows the stages they grew through.
  c.hatchedAt = ctx.now - age * DAY;
  c.createdAt = c.hatchedAt - DAY;
  s.unlocked[species.id] = STAGES.filter((st) => firstLevelOf(st, species.id, rules) <= c.level || s.unlocked[species.id]?.includes(st));
  const seen = s.seen[species.id];
  if (seen) seen.at = Math.min(seen.at, c.hatchedAt);
  if (hen.dead !== undefined) {
    Object.assign(c, { status: 'dead', location: 'memorial', care: 0, causeOfDeath: 'strike', diedAt: ctx.now - hen.dead * DAY });
    s.order = s.order.filter((id) => id !== c.id);
  }
}

/** Care and EXP last: check-ins, missed days and fights on the way change both. */
function lastTouches(c: Chicken | undefined, hen: Hen): void {
  if (c?.status !== 'alive') return;
  c.care = hen.care ?? 100;
  c.zeroCareAt = null;
  c.exp = hen.almost ? rules.expToNext(c.level, speciesOf(rules, hen.species)) - 1 : Math.min(c.exp, 3);
}

interface Built {
  account: Sample;
  plan: Plan;
  tz: string;
  state: FarmState;
  slotHen: string | null;
  ids: Map<Hen, string>;
}

const deadline = (): string => rules.checkin?.deadline ?? '08:00';

/** When the player checks in on a day: some minutes before the deadline, differently for each. */
function checkinAt(day: string, tz: string, i: number): number {
  return Math.max(startOfDay(day, tz) + MINUTE, zonedInstant(day, deadline(), tz) - (4 + ((i * 7) % 50)) * MINUTE);
}

/** The farm two weeks back, played forward to `until` by check-ins alone, then given its chickens. */
function build(account: Sample, i: number, now: number, until: number): Built {
  const plan = PLANS[account.key]!;
  const tz = zoneOf(account, now, deadline());
  const rng = seededRng('sample', account.key, now);
  const ids = new Map<Hen, string>();
  const today = dayKey(now, tz);
  if (!plan.slot) {
    const days = plan.warmed ?? 0;
    const born = days > 0 ? startOfDay(addDays(today, -days), tz) : now - 20 * MINUTE;
    let state = createFarm({ userId: account.id, timezone: tz, now: born, rng, ownerName: account.name });
    for (let ago = days; ago > 0; ago--) {
      const r = apply(state, { type: 'checkin' }, { rules, now: checkinAt(addDays(today, -ago), tz, i), rng, origin: 'system' });
      if (r.error) throw new Error(`${account.key}: check-in ${ago} days ago: ${r.error.code}`);
      state = r.state;
    }
    return { account, plan, tz, state, slotHen: null, ids };
  }
  const slotHen = plan.slot;
  const first = addDays(today, -13);
  // Hatched by the first check-in, as the chicken the plan wants.
  const hatchRules = { ...rules, hatch: { ...rules.hatch, count: 1, pick: () => slotHen.species } };
  let state = createFarm({ userId: account.id, timezone: tz, now: startOfDay(first, tz), rng, ownerName: account.name });
  for (let ago = 13; ago > 0; ago--) {
    const at = checkinAt(addDays(today, -ago), tz, i);
    if (at > until || plan.missed?.includes(ago)) continue;
    const r = apply(state, { type: 'checkin' }, { rules: hatchRules, now: at, rng, origin: 'system' });
    if (r.error) throw new Error(`${account.key}: check-in ${ago} days ago: ${r.error.code}`);
    state = r.state;
  }
  const s = structuredClone(state);
  const ctx: DebugContext = { rules, now: until, rng };
  const slot = slotChicken(s);
  if (!slot || slot.status !== 'alive') throw new Error(`${account.key}: nothing hatched`);
  setLevel(s, slot, slotHen.level, rules);
  shape(s, slot, slotHen, ctx, 10);
  ids.set(slotHen, slot.id);
  (plan.hens ?? []).forEach((hen, k) => {
    const c = spawnChickens(s, [hen.level], ctx, hen.species)[0]!;
    if (hen.where === 'garden' && c.location !== 'garden') throw new Error(`${account.key}: no room in the garden for ${hen.species}`);
    if (hen.where === 'storage' && c.location === 'garden') {
      c.location = 'storage';
      s.order = s.order.filter((id) => id !== c.id);
    }
    shape(s, c, hen, ctx, 12 + hen.level * 5 + k);
    ids.set(hen, c.id);
  });
  s.createdAt = joinedAt(now);
  return { account, plan, tz, state: s, slotHen: slot.id, ids };
}

// ---------------------------------------------------------------- the last days

interface Step {
  at: number;
  run: (at: number) => Promise<unknown>;
}

/** Changes a sample farm outside the rules, brought up to `at` first. */
async function edit(userId: string, at: number, change: (s: FarmState) => void): Promise<void> {
  await db().transaction(async (tx) => {
    const { farm } = await settleLocked(tx, await lockFarm(tx, userId), at);
    const s = structuredClone(farm.state);
    change(s);
    await saveFarm(tx, farm, s, at);
  });
}

/** A real fight between two players, to the end. A win meets a team with 1 HP left, a loss gives up. */
async function fight(attacker: User, defenderId: string, won: boolean, at: number): Promise<void> {
  let b = (await startFight(attacker, { mode: 'real', opponent: 'player', opponentId: defenderId }, at)).battle;
  if (!won) {
    await playFight(attacker, b.id, { type: 'battleForfeit' }, at);
    return;
  }
  await edit(attacker.id, at, (s) => { for (const f of s.battle!.foe.team) f.hp = 1; });
  for (let n = 0; n < 80 && b.phase !== 'ended'; n++) {
    const legal = legalActions(b, rules);
    const power = (a: (typeof legal)[number]) => (a.type === 'move' ? MOVES[a.move]?.power ?? 0 : -1);
    const action = legal.reduce((best, a) => (power(a) > power(best) ? a : best), legal[0]!);
    b = (await playFight(attacker, b.id, { type: 'battleAct', action }, at)).battle;
  }
  if (b.result !== 'won') throw new Error(`${attacker.displayName} was to win`);
}

/** Leaves the offers and fights other players have with the sample players in order, before those go. */
async function letGo(now: number): Promise<void> {
  const t = schema.tradeOffers;
  const live = await db().select({ offer: t.offer }).from(t).where(and(
    inArray(t.status, ['OPEN', 'COUNTER_PROPOSED']),
    or(inArray(t.creatorId, [...SAMPLE_IDS]), inArray(t.targetId, [...SAMPLE_IDS]), inArray(t.responderId, [...SAMPLE_IDS])),
  ));
  for (const { offer: o } of live) {
    const step: [string, TradeStep] = SAMPLE_IDS.includes(o.creatorId) ? [o.creatorId, 'cancel']
      : o.targetId && SAMPLE_IDS.includes(o.targetId) ? [o.targetId, 'decline'] : [o.responderId!, 'cancel'];
    await stepOffer({ id: step[0] } as User, o.id, step[1], undefined, now);
  }
  const b = schema.battles;
  const open = await db().select({ id: b.id, attackerId: b.attackerId }).from(b)
    .where(and(eq(b.status, 'active'), inArray(b.defenderId, [...SAMPLE_IDS]), notInArray(b.attackerId, [...SAMPLE_IDS])));
  for (const x of open) await edit(x.attackerId, now, (s) => { if (s.battle?.id === x.id) s.battle = null; });
}

const HOLIDAYS = { sample: 'Ngày nghỉ mẫu', newYear: 'Tết Dương lịch (mẫu)' };

export interface SeedResult {
  players: number;
  chickens: number;
  fights: number;
  offers: number;
}

let running: Promise<SeedResult> | null = null;

/** Makes the sample players, or puts them back as they were. A second call meanwhile waits for the first. */
export function seed(now = Date.now()): Promise<SeedResult> {
  running ??= make(now).finally(() => { running = null; });
  return running;
}

/** Only for a database on this machine, and never in production: anyone can sign in as these players. */
export function seedAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.NODE_ENV === 'production') return false;
  try {
    const host = new URL(env.DATABASE_URL ?? '').hostname;
    return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

async function make(now: number): Promise<SeedResult> {
  if (!seedAllowed()) throw new Error('Sample data is only for a development database on this machine.');
  await loadDaysOff();
  await letGo(now);

  // Three and a half days back: the farms as they were. From there on, everything goes through the server.
  const from = now - LEAD;
  const built = SAMPLES.map((a, i) => build(a, i, now, from));
  const users = await db().transaction(async (tx) => {
    const b = schema.battles;
    const t = schema.tradeOffers;
    const ids = [...SAMPLE_IDS];
    await tx.delete(b).where(or(inArray(b.attackerId, ids), inArray(b.defenderId, ids)));
    await tx.delete(t).where(or(inArray(t.creatorId, ids), inArray(t.targetId, ids), inArray(t.responderId, ids)));
    const out = new Map<string, User>();
    for (const x of built) {
      const row = {
        tokenHash: hashToken(x.account.token), checkinId: x.account.checkinId, displayName: x.account.name, timezone: x.tz,
        inboxSeenAt: null, createdAt: new Date(x.state.createdAt),
      };
      const [u] = await tx.insert(schema.users).values({ id: x.account.id, ...row })
        .onConflictDoUpdate({ target: schema.users.id, set: row }).returning();
      out.set(x.account.key, u!);
      // An existing farm is replaced as one more change, so tabs that have it open follow.
      const old = (await lockFarms(tx, [x.account.id])).get(x.account.id);
      if (old) await saveFarm(tx, old, x.state, x.state.settledAt);
      else await insertFarm(tx, x.state, x.state.settledAt);
    }
    return out;
  });

  const user = (key: string): User => users.get(key)!;
  const hen = new Map(built.flatMap((x) => [...x.ids].flatMap(([h, id]) => (h.tag ? [[h.tag, id] as const] : []))));
  const steps: Step[] = [];
  const ago = (hours: number, run: Step['run']): void => void steps.push({ at: now - hours * HOUR, run });

  // Check-ins of the last days, by Check-in ID as the outside system sends them.
  built.forEach(({ account, plan, tz, slotHen }, i) => {
    if (!slotHen) return;
    const today = dayKey(now, tz);
    const checkin = (at: number) => void steps.push({ at, run: (t) => recordCheckin(account.checkinId, t) });
    for (let n = 4; n > 0; n--) {
      const at = checkinAt(addDays(today, -n), tz, i);
      if (at > from && !plan.missed?.includes(n)) checkin(at);
    }
    const how = plan.today ?? 'onTime';
    if (how === 'onTime') checkin(Math.min(checkinAt(today, tz, i), Math.max(startOfDay(today, tz), now - 5 * MINUTE)));
    const late = zonedInstant(today, deadline(), tz) + 75 * MINUTE;
    if (how === 'late' && late <= now) checkin(late);
  });
  // Its last care goes with the missed day.
  const lost = built.find((x) => x.account.key === 'vuamat')!;
  steps.push({
    at: zonedInstant(addDays(dayKey(now, lost.tz), -1), deadline(), lost.tz) - MINUTE,
    run: (t) => edit(lost.account.id, t, (s) => { slotChicken(s)!.care = 25; }),
  });

  // Fight news for Minh Anh: two read, three new.
  const minh = user('minh');
  const basket = (n: number) => (t: number) => edit(minh.id, t, (s) => { s.feathers.basket = n; });
  ago(55.1, basket(4));
  ago(55, (t) => fight(user('dai'), minh.id, true, t));
  ago(30, (t) => fight(user('mo'), minh.id, false, t));
  ago(3.1, basket(4));
  ago(3, (t) => fight(user('dai'), minh.id, true, t));
  ago(2.6, basket(0));
  ago(2.5, (t) => fight(user('long'), minh.id, true, t));
  ago(2, (t) => fight(user('gio'), minh.id, false, t));
  // Two of Minh Anh's own fights today: a paid win (no second reward from Gà Mờ) and a loss.
  const morning = startOfDay(dayKey(now, HOME_ZONE), HOME_ZONE);
  const todayAt = (hours: number): number => Math.max(now - hours * HOUR, Math.min(now, morning + (10 - hours) * MINUTE));
  steps.push({ at: todayAt(1.5), run: (t) => fight(minh, user('mo').id, true, t) });
  steps.push({ at: todayAt(1.2), run: (t) => fight(minh, user('thu').id, false, t) });
  // One fight left in the middle yesterday, too long ago to come back to.
  ago(26, async (t) => {
    const b = (await startFight(user('bo'), { mode: 'real', opponent: 'player', opponentId: user('bao').id }, t)).battle;
    await playFight(user('bo'), b.id, { type: 'battleAct', action: legalActions(b, rules).find((a) => a.type === 'move')! }, t);
  });
  // And one left just now.
  ago(0.2, async (t) => {
    const me = user('dang');
    let b = (await startFight(me, { mode: 'real', opponent: 'player', opponentId: user('bao').id }, t)).battle;
    const action = legalActions(b, rules).find((a) => a.type === 'move')!;
    b = (await playFight(me, b.id, { type: 'battleAct', action }, t)).battle;
    await edit(me.id, t, (s) => {
      for (const side of [s.battle!.player, s.battle!.foe]) for (const f of side.team) f.hp = Math.max(f.hp, Math.ceil(f.stats.hp * 0.6));
      let x = debugSetStatus(s.battle!, 'player', 'burn');
      x = debugSetStage(debugSetStage(x, 'player', 'atk', 2), 'player', 'spe', -1);
      x = debugSetStatus(x, 'foe', 'paralysis');
      s.battle = debugSetEffect(debugSetEffect(x, 'foe', 'armorWall'), 'player', 'fairWind');
    });
  });

  // Trades: every way an offer can stand, seen from Minh Anh.
  const offer = async (key: string, req: OfferRequest, t: number) => (await makeOffer(user(key), req, t)).id;
  const open = (tag: string, species: string | null): OfferRequest => ({ kind: 'open', chickenId: hen.get(tag)!, requestedSpeciesId: species });
  const direct = (tag: string, to: string, wanted: string): OfferRequest => ({ kind: 'direct', chickenId: hen.get(tag)!, targetId: user(to).id, requestedChickenId: hen.get(wanted)! });
  const answer = (key: string, id: string, tag: string, t: number) => stepOffer(user(key), id, 'counter', hen.get(tag), t);
  ago(60, async (t) => {
    const id = await offer('thu', open('thu-gift', null), t);
    await answer('minh', id, 'minh-mouse', t);
    await stepOffer(user('thu'), id, 'accept-counter', undefined, t);
  });
  ago(50, async (t) => stepOffer(user('bao'), await offer('minh', direct('minh-horse', 'bao', 'bao-daumoi'), t), 'decline', undefined, t));
  ago(40, async (t) => stepOffer(minh, await offer('minh', open('minh-horse', 'cat'), t), 'cancel', undefined, t));
  ago(20, (t) => offer('lan', direct('lan-rainbow', 'minh', 'minh-fish'), t));
  ago(18, async (t) => answer('bao', await offer('minh', open('minh-goat', null), t), 'bao-monkey', t));
  ago(10, async (t) => answer('minh', await offer('hoa', open('hoa-devil', null), t), 'minh-buffalo', t));
  ago(8, (t) => offer('tung', direct('tung-chicken', 'minh', 'minh-snake'), t));
  ago(7, (t) => offer('khoa', open('khoa-dragon', 'panda'), t));
  ago(6, (t) => offer('minh', open('minh-pig', 'devil'), t));
  ago(5, (t) => offer('minh', direct('minh-robot', 'thu', 'thu-zombie'), t));
  ago(4, (t) => offer('hanh', open('hanh-alien', 'rainbow'), t));
  ago(3.5, (t) => offer('nam', open('nam-pig', null), t));

  steps.sort((a, b) => a.at - b.at);
  for (const s of steps) await s.run(s.at);

  // Two that ended before the farms begin: 6 days ago, still listed, and 8 days ago, hidden by now. They change no farm.
  const past = (days: number, species: string, status: 'DECLINED' | 'CANCELLED'): TradeOffer => ({
    id: randomUUID(), kind: status === 'DECLINED' ? 'direct' : 'open', creatorId: minh.id, offeredChickenId: hen.get('minh-horse')!,
    requestedSpeciesId: status === 'DECLINED' ? null : species, targetId: status === 'DECLINED' ? user('bao').id : null,
    requestedChickenId: status === 'DECLINED' ? hen.get(species)! : null, responderId: null, counterChickenId: null, status,
    createdAt: now - days * DAY - 5 * HOUR, completedAt: null, closedAt: now - days * DAY,
  });
  await db().insert(schema.tradeOffers).values([past(6, 'bao-monkey', 'DECLINED'), past(8, 'dog', 'CANCELLED')].map((o) => ({
    id: o.id, kind: o.kind, status: o.status, creatorId: o.creatorId, targetId: o.targetId, responderId: null,
    offer: o, createdAt: new Date(o.createdAt), updatedAt: new Date(o.closedAt!),
  })));

  // Now: finished fights are closed (one that ran out of time tells its player first), care and EXP are what the plan says.
  for (const x of built) {
    await edit(x.account.id, now, (s) => {
      if (s.battle?.phase === 'ended' && !s.battle.expired) s.battle = null;
      if (!x.plan.slot) return;
      for (const [h, id] of x.ids) if (x.account.key !== 'tre' && h.dead === undefined) lastTouches(s.chickens.find((c) => c.id === id), h);
      x.plan.finish?.(s, slotChicken(s)!, { rules, now, rng: seededRng('finish', x.account.key, now) });
    });
  }
  await db().update(schema.users).set({ inboxSeenAt: new Date(now - 20 * HOUR) }).where(eq(schema.users.id, minh.id));

  // Two days off ahead, next to any that were imported.
  await db().delete(schema.daysOff).where(inArray(schema.daysOff.name, Object.values(HOLIDAYS)));
  forgetDaysOff();
  await loadDaysOff();
  const today = dayKey(now, HOME_ZONE);
  const taken = new Set((await db().select({ day: schema.daysOff.day }).from(schema.daysOff)).map((d) => d.day));
  await importDaysOff([
    { day: addDays(today, 3), name: HOLIDAYS.sample }, { day: `${Number(today.slice(0, 4)) + 1}-01-01`, name: HOLIDAYS.newYear },
  ].filter((d) => !taken.has(d.day)), null);

  // Tabs that are open on a sample player read everything again.
  return db().transaction(async (tx) => {
    const farms = await tx.select({ id: schema.farms.userId, rev: schema.farms.rev, state: schema.farms.state }).from(schema.farms)
      .where(inArray(schema.farms.userId, [...SAMPLE_IDS]));
    for (const f of farms) {
      await announce(tx, f.id, { type: 'farm', rev: f.rev });
      await announce(tx, f.id, { type: 'trades' });
      await announce(tx, f.id, { type: 'inbox' });
    }
    const fights = await tx.select({ id: schema.battles.id }).from(schema.battles).where(inArray(schema.battles.attackerId, [...SAMPLE_IDS]));
    const offers = await tx.select({ id: schema.tradeOffers.id }).from(schema.tradeOffers).where(inArray(schema.tradeOffers.creatorId, [...SAMPLE_IDS]));
    return {
      players: farms.length, chickens: farms.reduce((n, f) => n + f.state.chickens.filter((c) => c.speciesId).length, 0),
      fights: fights.length, offers: offers.length,
    };
  });
}
