import { describe, expect, it } from 'vitest';
import type { Player } from './api';
import { T0, api, checkIn, giveChickens, newPlayer } from './api';

/** A player's open event stream. */
async function stream(p: Player) {
  const ac = new AbortController();
  const r = await api('GET', '/v1/events', { token: p.token, signal: ac.signal });
  expect(r.status).toBe(200);
  expect(r.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
  const reader = r.res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  const seen: { type: string; data: unknown }[] = [];

  /** Reads until a block matches, or fails after `ms`. */
  async function until(match: (block: string) => boolean, ms = 5000): Promise<string> {
    const deadline = Date.now() + ms;
    for (;;) {
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const type = /^event: (.+)$/m.exec(block)?.[1];
        if (type) seen.push({ type, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) });
        if (match(block)) return block;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no matching event; got ${JSON.stringify(seen)}`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`timed out; got ${JSON.stringify(seen)}`)), left); }),
      ]).finally(() => clearTimeout(timer));
      if (chunk.done) throw new Error('stream ended');
      buf += chunk.value;
    }
  }

  await until((b) => b.includes(': connected'));
  return {
    seen,
    async next(type: string) {
      const block = await until((b) => b.startsWith(`event: ${type}\n`));
      return JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Record<string, unknown>;
    },
    async close() {
      ac.abort();
      // The server closes its side: the reader reaches the end (after anything still buffered) rather than hanging.
      for (let i = 0; i < 20; i++) {
        const r = await reader.read().catch(() => ({ done: true as const }));
        if (r.done) return;
      }
      throw new Error('the stream stayed open');
    },
  };
}

describe('live events: rules', () => {
  it('tells every open stream when the days off change', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const a = await stream(ana);
    const b = await stream(bo);
    const r = await api('PUT', '/v1/days-off', { headers: { authorization: 'Bearer test-admin-key' }, body: { days: [{ day: '2027-01-01' }] } });
    expect(r.status).toBe(200);
    expect(await a.next('rules')).toEqual({});
    expect(await b.next('rules')).toEqual({});
    await a.close();
    await b.close();
  });
});

describe('live events', () => {
  it('needs a token', async () => {
    expect((await api('GET', '/v1/events', { now: T0 })).status).toBe(401);
  });

  it('tells the player when a check-in arrives, with the new revision', async () => {
    const bo = await newPlayer();
    const s = await stream(bo);
    expect((await checkIn(bo, T0)).status).toBe(200);
    const e = await s.next('farm');
    const farm = await api('GET', '/v1/farm', { token: bo.token, now: T0 });
    expect(e.rev).toBe(farm.body.rev);
    await s.close();
  });

  it('tells the invited player of a direct offer, and everyone of an open one', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    const cy = await newPlayer();
    const [a1, a2] = await giveChickens(ana, [5, 5], 'cat');
    const [b] = await giveChickens(bo, [6], 'dog');
    const [sb, sc] = [await stream(bo), await stream(cy)];

    const direct = await api('POST', '/v1/trades', { token: ana.token, now: T0, body: { kind: 'direct', chickenId: a1, targetId: bo.userId, requestedChickenId: b } });
    expect(direct.status).toBe(200);
    await sb.next('trades');

    const open = await api('POST', '/v1/trades', { token: ana.token, now: T0, body: { kind: 'open', chickenId: a2, requestedSpeciesId: null } });
    expect(open.status).toBe(200);
    await sc.next('trades');
    // Cy heard nothing of the direct offer.
    expect(sc.seen.filter((e) => e.type === 'trades')).toHaveLength(1);
    await sb.close();
    await sc.close();
  });

  it('tells the defender when their garden is attacked', async () => {
    const ana = await newPlayer();
    const bo = await newPlayer();
    await giveChickens(ana, [5], 'cat');
    await giveChickens(bo, [5], 'dog');
    const s = await stream(bo);
    const fight = await api('POST', '/v1/battles', { token: ana.token, now: T0, body: { mode: 'real', opponent: 'player', opponentId: bo.userId } });
    await api('POST', `/v1/battles/${fight.body.battle.id}/forfeit`, { token: ana.token, now: T0 });
    await s.next('farm');
    await s.next('inbox');
    await s.close();
  });
});
