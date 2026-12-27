import { describe, expect, it } from 'vitest';
import type { FarmState } from '@petfarm/core';
import { DAY, HOUR, T0, api, checkIn, farmOf, giveChickens, newPlayer, warmEgg } from './api';

const slotOf = (s: FarmState) => s.chickens.find((c) => c.id === s.slotId)!;

describe('session', () => {
  it('creates a player with a token, a Check-in ID and the rules, and knows them by the token after', async () => {
    const created = await api('POST', '/v1/session', { body: { timezone: 'Asia/Ho_Chi_Minh' }, now: T0 });
    expect(created.status).toBe(201);
    const s = created.body;
    expect(s.token).toMatch(/^pf_[\w-]{40,}$/);
    expect(s.checkinId).toMatch(/^PF-[A-HJ-NP-Z2-9]{5}$/);
    expect(s.displayName).toMatch(/^Nông dân \d{4}$/);
    expect(s.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(s.rules).toEqual({
      preset: 'dailyCheckin',
      overrides: expect.objectContaining({ checkin: { source: 'external', noCheckin: 'miss', deadline: '08:00', daysOff: [] } }),
    });

    const again = await api('GET', '/v1/session', { token: s.token });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ userId: s.userId, displayName: s.displayName, checkinId: s.checkinId, timezone: s.timezone, rules: s.rules, features: s.features });
    // The optional routes this server has.
    expect(s.features).toEqual(['playerSearch', 'tradePartner']);

    // A new player starts with an egg in the care slot.
    const farm = await farmOf(s);
    expect(farm.userId).toBe(s.userId);
    expect(slotOf(farm).speciesId).toBeNull();
  });

  it('refuses a missing or unknown token, and falls back to UTC for a timezone it does not know', async () => {
    expect((await api('GET', '/v1/farm')).body).toEqual({ error: { code: 'unauthorized', detail: 'no token' } });
    const r = await api('GET', '/v1/session', { token: 'pf_nobody' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthorized');
    const odd = await api('POST', '/v1/session', { body: { timezone: 'Mars/Olympus' } });
    expect(odd.body.timezone).toBe('UTC');
  });

  it('renames the player and gives a new Check-in ID; the old ID stops working', async () => {
    const p = await newPlayer();
    const r = await api('PATCH', '/v1/session', { token: p.token, body: { displayName: '  Gà Trùm ', newCheckinId: true } });
    expect(r.status).toBe(200);
    expect(r.body.displayName).toBe('Gà Trùm');
    expect(r.body.checkinId).not.toBe(p.checkinId);
    expect((await farmOf(p)).ownerName).toBe('Gà Trùm');
    expect((await checkIn(p, T0)).status).toBe(404);
    expect((await checkIn({ ...p, checkinId: r.body.checkinId }, T0)).status).toBe(200);
    expect((await api('PATCH', '/v1/session', { token: p.token, body: { displayName: '' } })).status).toBe(400);
  });

  it('answers unknown API paths with the error body', async () => {
    const r = await api('GET', '/v1/nothing-here');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: { code: 'notFound', detail: 'route' } });
  });
});

describe('check-ins from the outside system', () => {
  it('needs the key, and a Check-in ID it knows', async () => {
    const p = await newPlayer();
    const noKey = await api('POST', '/v1/checkins', { body: { checkinId: p.checkinId } });
    expect(noKey.status).toBe(401);
    const wrong = await api('POST', '/v1/checkins', { headers: { authorization: 'Bearer nope' }, body: { checkinId: p.checkinId } });
    expect(wrong.status).toBe(401);
    // A player's own token is not the key.
    const player = await api('POST', '/v1/checkins', { token: p.token, body: { checkinId: p.checkinId } });
    expect(player.status).toBe(401);
    const unknown = await checkIn({ ...p, checkinId: 'PF-ZZZZZ' }, T0);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('notFound');
  });

  it('hatches the egg with the third on-time check-in', async () => {
    const p = await newPlayer();
    const egg = async (day: number) => {
      expect((await checkIn(p, T0 + day * DAY)).body).toMatchObject({ onTime: true, repeated: false });
      const c = slotOf(await farmOf(p, T0 + day * DAY));
      return [c.status, c.incubation];
    };
    expect(slotOf(await farmOf(p))).toMatchObject({ status: 'egg', incubation: 0 });
    expect(await egg(0)).toEqual(['egg', 1]);
    expect(await egg(1)).toEqual(['egg', 2]);
    expect((await egg(2))[0]).toBe('alive');
  });

  it('counts a repeat once, and calls a late one missed', async () => {
    const p = await newPlayer();
    const before = await api('GET', '/v1/farm', { token: p.token, now: T0 });
    const first = await checkIn(p, T0);
    expect(first.body).toEqual({ day: '2026-12-16', onTime: true, repeated: false });
    const after = await api('GET', '/v1/farm', { token: p.token, now: T0 });
    expect(after.body.rev).toBeGreaterThan(before.body.rev);
    expect(slotOf(after.body.state).incubation).toBe(1);
    // The same day again, even in lower case: nothing changes.
    const again = await checkIn({ ...p, checkinId: p.checkinId.toLowerCase() }, T0 + HOUR);
    expect(again.body).toEqual({ day: '2026-12-16', onTime: true, repeated: true });
    expect((await api('GET', '/v1/farm', { token: p.token, now: T0 + HOUR })).body.rev).toBe(after.body.rev);
    // Next day at 09:00: recorded, but late.
    const late = await checkIn(p, T0 + DAY + 1.5 * HOUR);
    expect(late.body).toEqual({ day: '2026-12-17', onTime: false, repeated: false });
  });

  it('lets a chicken die after four missed days, seen on the next read', async () => {
    const p = await newPlayer();
    await warmEgg(p);
    await checkIn(p, T0);
    const alive = slotOf(await farmOf(p, T0));
    expect(alive.status).toBe('alive');
    // Four deadlines pass with no check-in: −25 care each.
    const later = await farmOf(p, T0 + 4 * DAY + HOUR);
    const c = later.chickens.find((x) => x.id === alive.id)!;
    expect(c.status).toBe('dead');
    expect(c.care).toBe(0);
  });
});

describe('farm actions', () => {
  it("runs the player's actions, and refuses what the rules refuse with the farm", async () => {
    const p = await newPlayer();
    await warmEgg(p);
    await checkIn(p, T0);
    const chick = slotOf(await farmOf(p));
    const ok = await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'rename', chickenId: chick.id, nickname: 'Nắng' } }, now: T0 });
    expect(ok.status).toBe(200);
    expect(ok.body.events).toEqual([]);
    expect(ok.body.state.chickens.find((c: { id: string }) => c.id === chick.id).nickname).toBe('Nắng');

    // Check-ins come from outside: the player's own is refused, with the farm so the overlay keeps in step.
    const own = await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'checkin' } }, now: T0 });
    expect(own.status).toBe(422);
    expect(own.body.error.code).toBe('checkinExternal');
    expect(own.body.rev).toBe(ok.body.rev);
    expect(own.body.state.userId).toBe(p.userId);

    // Fights have their own routes.
    const fight = await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'battleForfeit' } }, now: T0 });
    expect(fight.status).toBe(422);
    expect(fight.body.error).toEqual({ code: 'invalid', detail: 'fights use /api/v1/battles' });

    const bad = await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'train', chickenId: chick.id, stat: 'luck', points: 1 } } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid');
    expect((await api('POST', '/v1/farm/actions', { token: p.token, body: { nothing: true } })).status).toBe(400);
  });

  it('hands a team pick to the rules, which refuse it: here the garden is the team', async () => {
    const p = await newPlayer();
    const [a, b] = await giveChickens(p, [5, 6]);
    const pick = await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'setTeam', team: [b, a] } }, now: T0 });
    expect(pick.status).toBe(422);
    expect(pick.body.error.code).toBe('featureOff');
    expect((await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'setTeam', team: 'all' } } })).status).toBe(400);
  });

  it('keeps the language the player picks', async () => {
    const p = await newPlayer();
    await api('POST', '/v1/farm/actions', { token: p.token, body: { action: { type: 'setLocale', locale: 'en' } } });
    expect((await farmOf(p)).locale).toBe('en');
  });
});
