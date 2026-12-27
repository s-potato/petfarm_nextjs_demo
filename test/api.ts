// Calls the app's route handlers the way HTTP would, by method and path, as in the REST contract.
import type { BattleState, FarmState } from '@petfarm/core';
import { spawnChickens } from '@petfarm/core/debug';
import { seededRng } from '@petfarm/core';
import * as session from '@/app/api/v1/session/route';
import * as farm from '@/app/api/v1/farm/route';
import * as actions from '@/app/api/v1/farm/actions/route';
import * as events from '@/app/api/v1/events/route';
import * as checkins from '@/app/api/v1/checkins/route';
import * as trades from '@/app/api/v1/trades/route';
import * as partners from '@/app/api/v1/trades/partners/route';
import * as partner from '@/app/api/v1/trades/partners/[id]/route';
import * as daysOff from '@/app/api/v1/days-off/route';
import * as tradeStep from '@/app/api/v1/trades/[id]/[step]/route';
import * as battles from '@/app/api/v1/battles/route';
import * as current from '@/app/api/v1/battles/current/route';
import * as turn from '@/app/api/v1/battles/[id]/turn/route';
import * as forfeit from '@/app/api/v1/battles/[id]/forfeit/route';
import * as players from '@/app/api/v1/players/route';
import * as garden from '@/app/api/v1/players/[id]/garden/route';
import * as inbox from '@/app/api/v1/inbox/route';
import * as seen from '@/app/api/v1/inbox/seen/route';
import * as rankings from '@/app/api/v1/rankings/route';
import * as missing from '@/app/api/[...path]/route';
import { db } from '@/server/db';
import { lockFarm, saveFarm } from '@/server/farms';
import { rules } from '@/server/rules';

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ROUTES: [string, string, Handler][] = [
  ['POST', '/v1/session', session.POST], ['GET', '/v1/session', session.GET], ['PATCH', '/v1/session', session.PATCH],
  ['GET', '/v1/farm', farm.GET], ['POST', '/v1/farm/actions', actions.POST],
  ['GET', '/v1/events', events.GET], ['POST', '/v1/checkins', checkins.POST],
  ['GET', '/v1/trades', trades.GET], ['POST', '/v1/trades', trades.POST], ['GET', '/v1/trades/partners', partners.GET],
  ['GET', '/v1/trades/partners/:id', partner.GET as Handler], ['GET', '/v1/days-off', daysOff.GET], ['PUT', '/v1/days-off', daysOff.PUT],
  ['POST', '/v1/trades/:id/:step', tradeStep.POST as Handler],
  ['POST', '/v1/battles', battles.POST], ['GET', '/v1/battles/current', current.GET],
  ['POST', '/v1/battles/:id/turn', turn.POST as Handler], ['POST', '/v1/battles/:id/forfeit', forfeit.POST as Handler],
  ['GET', '/v1/players', players.GET], ['GET', '/v1/players/:id/garden', garden.GET as Handler],
  ['GET', '/v1/inbox', inbox.GET], ['POST', '/v1/inbox/seen', seen.POST], ['GET', '/v1/rankings', rankings.GET],
];

function match(method: string, path: string): { handler: Handler; params: Record<string, string> } {
  const parts = path.split('?')[0]!.split('/').filter(Boolean);
  for (const [m, pattern, handler] of ROUTES) {
    if (m !== method) continue;
    const want = pattern.split('/').filter(Boolean);
    if (want.length !== parts.length) continue;
    const params: Record<string, string> = {};
    if (want.every((w, i) => (w.startsWith(':') ? ((params[w.slice(1)] = decodeURIComponent(parts[i]!)), true) : w === parts[i]))) return { handler, params };
  }
  return { handler: missing.GET as Handler, params: {} };
}

/** A refused request's body (typed loosely: tests read it only after checking the status). */
export interface ErrorBody {
  error: { code: string; detail?: string };
}

export interface Reply<T = any> {
  status: number;
  body: T & ErrorBody;
  res: Response;
}

export interface CallOptions {
  token?: string;
  body?: unknown;
  /** A body sent as it is (with its own content-type header), instead of JSON. */
  raw?: string;
  /** The server's clock for this request (x-debug-now). */
  now?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * What a fight in an answer tells that its player must not know: the seed, a foe that hasn't been out, a foe's numbers
 * and moves, or how long a sleep lasts. Every answer in every test is checked.
 */
export function leaks(answer: unknown, path = ''): string[] {
  if (!answer || typeof answer !== 'object') return [];
  if ('foe' in answer && 'player' in answer && 'history' in answer) {
    const b = answer as BattleState;
    const out: string[] = [];
    const say = (what: string) => out.push(`${path}: ${what}`);
    if (b.seed !== 0 || b.rng !== 0) say('seed');
    if (b.aiSkill !== undefined) say('aiSkill');
    for (const f of [...b.player.team, ...b.foe.team]) {
      if (f.sleepTurns !== 0) say('sleepTurns');
      if (f.effects?.confusion?.turns !== undefined) say('confusion turns');
    }
    b.foe.team.forEach((f, i) => {
      const seen = b.foe.active.includes(i) || f.facedBy.length > 0 || f.hp <= 0;
      if (!seen && (!f.hidden || f.speciesId || f.level || f.ref || f.stats.hp !== 1)) say(`foe ${i}, not out yet`);
      if (f.moves.length || f.nature || f.passive || f.friendship || f.stats.atk || f.genes.hp || f.training.hp) say(`numbers of foe ${i}`);
    });
    return out;
  }
  return Object.entries(answer).flatMap(([k, v]) => leaks(v, `${path}/${k}`));
}

export async function api<T = any>(method: string, path: string, o: CallOptions = {}): Promise<Reply<T>> {
  const { handler, params } = match(method, path);
  const headers: Record<string, string> = { ...o.headers };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  if (o.now !== undefined) headers['x-debug-now'] = String(o.now);
  const req = new Request(`http://farm.test/api${path}`, {
    method, headers, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)), signal: o.signal,
  });
  const res = await handler(req, { params: Promise.resolve(params) });
  if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) return { status: res.status, body: null as unknown as T & ErrorBody, res };
  const text = await res.text();
  const answer = text ? JSON.parse(text) : null;
  const told = leaks(answer);
  if (told.length) throw new Error(`${method} ${path} tells too much: ${told.join('; ')}`);
  return { status: res.status, body: answer as T & ErrorBody, res };
}

/** 07:30 on 16 Dec 2026 in Ho Chi Minh City (UTC+7): before the 08:00 deadline. */
export const T0 = Date.UTC(2026, 11, 16, 0, 30);
export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

export interface Player {
  token: string;
  userId: string;
  checkinId: string;
  displayName: string;
}

export async function newPlayer(now = T0): Promise<Player> {
  const r = await api('POST', '/v1/session', { body: { timezone: 'Asia/Ho_Chi_Minh' }, now });
  if (r.status !== 201) throw new Error(`session: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as Player;
}

export async function checkIn(p: Player, now: number): Promise<Reply> {
  return api('POST', '/v1/checkins', { headers: { authorization: 'Bearer test-checkin-key' }, body: { checkinId: p.checkinId }, now });
}

export async function farmOf(p: Player, now = T0): Promise<FarmState> {
  return (await api('GET', '/v1/farm', { token: p.token, now })).body.state as FarmState;
}

/** The farm as the server keeps it, with the whole fight. */
export const savedFarm = (p: Player): Promise<FarmState> => db().transaction(async (tx) => (await lockFarm(tx, p.userId)).state);

/** Changes a farm directly, outside the rules (test setup). */
export async function editFarm(p: Player, change: (s: FarmState) => void, now = T0): Promise<FarmState> {
  return db().transaction(async (tx) => {
    const f = await lockFarm(tx, p.userId);
    const s = structuredClone(f.state);
    change(s);
    return (await saveFarm(tx, f, s, now)).state;
  });
}

/** Brings the player's egg to one check-in before it hatches. */
export async function warmEgg(p: Player, now = T0): Promise<void> {
  await editFarm(p, (s) => { s.chickens.find((c) => c.id === s.slotId)!.incubation = rules.hatch.count - 1; }, now);
}

/** Hatches chickens straight into the garden (then storage) at these levels; their ids, in order. */
export async function giveChickens<const L extends readonly number[]>(
  p: Player, levels: L, speciesId?: string, now = T0,
): Promise<{ -readonly [K in keyof L]: string }> {
  let ids: string[] = [];
  await editFarm(p, (s) => {
    ids = spawnChickens(s, levels, { rules, now, rng: seededRng(p.userId, levels.join(',')) }, speciesId).map((c) => c.id);
  }, now);
  return ids as { -readonly [K in keyof L]: string };
}
