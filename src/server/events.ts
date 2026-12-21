// Live updates. A change is announced with Postgres NOTIFY inside the transaction that made it, so it
// goes out only if the change was saved, and reaches every server process; each process passes it on
// to the event streams (GET /api/v1/events) of that player.
import { sql } from 'drizzle-orm';
import { sqlClient } from './db';
import type { Tx } from './db';

export type LiveEvent = { type: 'farm'; rev: number } | { type: 'trades' } | { type: 'inbox'; unseen?: number };

const CHANNEL = 'petfarm';
/** Sent to every player (an open trade offer appeared or went away). */
export const EVERYONE = '*';

type Listener = (e: LiveEvent) => void;
const g = globalThis as unknown as { __petfarmBus?: { listeners: Map<string, Set<Listener>>; ready: Promise<unknown> | null } };
const bus = (g.__petfarmBus ??= { listeners: new Map(), ready: null });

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
  for (const fn of [...(bus.listeners.get(msg.u) ?? [])]) fn(msg.e);
}

/** Listens for a player's events (theirs and EVERYONE's). Resolves once the process is listening. */
export async function listen(userId: string, fn: Listener): Promise<() => void> {
  bus.ready ??= sqlClient().listen(CHANNEL, deliver).catch((e: unknown) => {
    bus.ready = null;
    throw e;
  });
  await bus.ready;
  for (const key of [userId, EVERYONE]) {
    let set = bus.listeners.get(key);
    if (!set) bus.listeners.set(key, (set = new Set<Listener>()));
    set.add(fn);
  }
  return () => {
    for (const key of [userId, EVERYONE]) bus.listeners.get(key)?.delete(fn);
  };
}
