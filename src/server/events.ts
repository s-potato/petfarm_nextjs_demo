// Live updates. A change is announced with Postgres NOTIFY inside the transaction that made it, so it
// goes out only if the change was saved, and reaches every server process; each process passes it on
// to the event streams (GET /api/v1/events) of that player.
import { sql } from 'drizzle-orm';
import { sqlClient } from './db';
import type { Tx } from './db';

export type LiveEvent =
  | { type: 'farm'; rev: number }
  | { type: 'trades' }
  | { type: 'inbox'; unseen?: number }
  /** The server's rules changed (new days off): overlays read their session again. */
  | { type: 'rules' };

const CHANNEL = 'petfarm';
/** Sent to every player (an open trade offer appeared or went away, the rules changed). */
export const EVERYONE = '*';

type Listener = (e: LiveEvent) => void;
interface Bus {
  listeners: Map<string, Set<Listener>>;
  /** Told when any process changes the rules (to drop cached days off). */
  onRules?: Set<() => void>;
  ready: Promise<unknown> | null;
}
const g = globalThis as unknown as { __petfarmBus?: Bus };
const bus: Bus = (g.__petfarmBus ??= { listeners: new Map(), ready: null });

/** LISTENs once per process. */
function listening(): Promise<unknown> {
  bus.ready ??= sqlClient().listen(CHANNEL, deliver).catch((e: unknown) => {
    bus.ready = null;
    throw e;
  });
  return bus.ready;
}

/** Announces an event to a player (or EVERYONE) when the transaction commits. */
export async function announce(tx: Tx, userId: string, event: LiveEvent): Promise<void> {
  await tx.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify({ u: userId, e: event })})`);
}

function deliver(payload: string): void {
  let msg: { u: string; e: LiveEvent };
  try {
    msg = JSON.parse(payload) as { u: string; e: LiveEvent };
  } catch {
    return;
  }
  if (msg.e.type === 'rules') for (const fn of [...(bus.onRules ?? [])]) fn();
  for (const fn of [...(bus.listeners.get(msg.u) ?? [])]) fn(msg.e);
}

/** Calls `fn` whenever any process announces a `rules` event. Resolves once the process is listening. */
export async function onRulesChanged(fn: () => void): Promise<void> {
  (bus.onRules ??= new Set()).add(fn);
  await listening();
}

/** Listens for a player's events (theirs and EVERYONE's). Resolves once the process is listening. */
export async function listen(userId: string, fn: Listener): Promise<() => void> {
  await listening();
  for (const key of [userId, EVERYONE]) {
    let set = bus.listeners.get(key);
    if (!set) bus.listeners.set(key, (set = new Set<Listener>()));
    set.add(fn);
  }
  return () => {
    for (const key of [userId, EVERYONE]) bus.listeners.get(key)?.delete(fn);
  };
}
