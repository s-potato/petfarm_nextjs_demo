// Fights over the API, for tests.
import { expect } from 'vitest';
import type { BattleAction, BattleState, FarmEvent, Rules } from '@petfarm/core';
import { MOVES, legalActions } from '@petfarm/core';
import { rules } from '@/server/rules';
import type { Player, Reply } from './api';
import { T0, api } from './api';

export interface Fight {
  battle: BattleState;
  events: FarmEvent[];
}

export const start = (p: Player, body: unknown, now = T0) => api<Fight>('POST', '/v1/battles', { token: p.token, body, now });
export const pvp = (p: Player, defender: Player, now = T0) => start(p, { mode: 'real', opponent: 'player', opponentId: defender.userId }, now);
export const turn = (p: Player, id: string, action: BattleAction, now = T0, step?: number) =>
  api<Fight>('POST', `/v1/battles/${id}/turn`, { token: p.token, body: { action, step }, now });
export const current = async (p: Player, now = T0): Promise<BattleState | null> =>
  (await api<{ battle: BattleState | null }>('GET', '/v1/battles/current', { token: p.token, now })).body.battle;
export const forfeit = (p: Player, id: string, now = T0) => api<Fight>('POST', `/v1/battles/${id}/forfeit`, { token: p.token, now });

/** Runs with other fight rules than this server's, as a host could set them, then puts them back. */
export async function withFightRules(change: (b: Rules['battle']) => void, run: () => Promise<void>): Promise<void> {
  const before = structuredClone(rules.battle);
  change(rules.battle);
  try {
    await run();
  } finally {
    Object.assign(rules.battle, before);
  }
}

/** The strongest legal move, else whatever is legal (a switch, or a forced turn). */
export function pick(b: BattleState): BattleAction {
  const legal = legalActions(b);
  const power = (a: BattleAction) => (a.type === 'move' ? MOVES[a.move]?.power ?? 0 : -1);
  return legal.reduce((best, a) => (power(a) > power(best) ? a : best), legal[0]!);
}

/** Plays the fight to its end; returns the last state and every reply's events. */
export async function playOut(p: Player, b: BattleState, now = T0): Promise<Fight> {
  const events: FarmEvent[] = [];
  for (let i = 0; i < 300 && b.phase !== 'ended'; i++) {
    const r: Reply<Fight> = await turn(p, b.id, pick(b), now, b.history.length);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    b = r.body.battle;
    events.push(...r.body.events);
  }
  expect(b.phase).toBe('ended');
  return { battle: b, events };
}
