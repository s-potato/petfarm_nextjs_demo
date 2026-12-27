import { describe, expect, it, vi } from 'vitest';
import { createFarm, presets, seededRng } from '@petfarm/core';
import { apply } from '@petfarm/core/server';
import { db, schema } from '@/server/db';
import { EVERYONE, announce } from '@/server/events';
import { parseIcs } from '@/server/ics';
import { checkinFromEnv, overridesFromEnv } from '@/server/rules';
import { DAY, HOUR, T0, api, checkIn, farmOf, newPlayer, warmEgg } from './api';

const admin = { authorization: 'Bearer test-admin-key' };
const put = (body: unknown, query = '') => api('PUT', `/v1/days-off${query}`, { headers: admin, body });
const days = async (year?: number) => (await api('GET', `/v1/days-off${year ? `?year=${year}` : ''}`)).body.days as { day: string; name: string | null }[];

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20270206',
  'DTEND;VALUE=DATE:20270211',
  'SUMMARY:Tết Nguyên Đán\\, nghỉ',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20270416',
  // A long line folded in two.
  'SUMMARY:Giỗ Tổ Hùng',
  '  Vương',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART:20270101T090000Z',
  'DTEND:20270101T100000Z',
  'SUMMARY:A meeting',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20270101',
  'RRULE:FREQ=YEARLY',
  'SUMMARY:Every new year',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('days off: import', () => {
  it('takes JSON with the admin key only, and lists the days to anyone', async () => {
    const p = await newPlayer();
    expect((await api('PUT', '/v1/days-off', { body: { days: [] } })).status).toBe(401);
    // Neither the check-in key nor a player's token is the admin key.
    expect((await api('PUT', '/v1/days-off', { headers: { authorization: 'Bearer test-checkin-key' }, body: { days: [] } })).status).toBe(401);
    expect((await api('PUT', '/v1/days-off', { token: p.token, body: { days: [] } })).status).toBe(401);

    const r = await put({ days: [{ day: '2027-04-30', name: 'Reunification Day' }, { day: '2027-05-01', name: 'Labour Day' }, { day: '2027-05-01', name: 'May Day' }] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ saved: 2, removed: 0, skipped: 0 });
    expect(await days()).toEqual([{ day: '2027-04-30', name: 'Reunification Day' }, { day: '2027-05-01', name: 'May Day' }]);

    expect((await put({ days: [{ day: '2027-02-30' }] })).body.error).toEqual({ code: 'invalid', detail: 'not a day: 2027-02-30' });
    expect((await put({ nothing: true })).status).toBe(400);
    expect((await api('PUT', '/v1/days-off', { headers: admin, raw: 'not json' })).status).toBe(400);
  });

  it('reads an .ics file: all-day events, each day of a longer one; the rest is skipped', async () => {
    expect(parseIcs(ICS)).toEqual({
      days: [
        ...['06', '07', '08', '09', '10'].map((d) => ({ day: `2027-02-${d}`, name: 'Tết Nguyên Đán, nghỉ' })),
        { day: '2027-04-16', name: 'Giỗ Tổ Hùng Vương' },
      ],
      // The meeting (not all-day) and the repeating event.
      skipped: 2,
    });
    const r = await api('PUT', '/v1/days-off', { headers: { ...admin, 'content-type': 'text/calendar' }, raw: ICS });
    expect(r.body).toEqual({ saved: 6, removed: 0, skipped: 2 });
    expect((await days(2027)).map((d) => d.day)).toEqual(['2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-02-10', '2027-04-16']);
  });

  it("replaces one year's days, and only that year's", async () => {
    await put({ days: [{ day: '2027-01-01' }, { day: '2027-09-02' }, { day: '2028-01-01' }] });
    const r = await put({ days: [{ day: '2027-09-03', name: 'National Day' }] }, '?replace=2027');
    expect(r.body).toEqual({ saved: 1, removed: 2, skipped: 0 });
    expect(await days()).toEqual([{ day: '2027-09-03', name: 'National Day' }, { day: '2028-01-01', name: null }]);
    // A day outside the year being replaced is a mistake.
    expect((await put({ days: [{ day: '2028-02-01' }] }, '?replace=2027')).body.error).toEqual({ code: 'invalid', detail: '2028-02-01 is not in 2027' });
    // An empty list clears the year.
    expect((await put({ days: [] }, '?replace=2028')).body).toEqual({ saved: 0, removed: 1, skipped: 0 });
    expect((await days()).map((d) => d.day)).toEqual(['2027-09-03']);
    expect((await put({ days: [] }, '?replace=soon')).status).toBe(400);
  });
});

describe('days off: the rules', () => {
  it('cost nothing on a day off, and a late check-in there keeps the streak', async () => {
    const p = await newPlayer();
    await warmEgg(p);
    await checkIn(p, T0);
    const slot = (s: Awaited<ReturnType<typeof farmOf>>) => s.chickens.find((c) => c.id === s.slotId)!;
    const before = slot(await farmOf(p, T0));
    // 17 Dec is a day off: its 08:00 deadline passes with nothing lost.
    await put({ days: [{ day: '2026-12-17', name: 'Test holiday' }] });
    const late = await checkIn(p, T0 + DAY + 2 * HOUR); // 09:30 on the 17th
    expect(late.body).toMatchObject({ day: '2026-12-17', onTime: false });
    const dayAfter = await farmOf(p, T0 + 2 * DAY - HOUR); // 06:30 on the 18th
    expect(slot(dayAfter).care).toBe(before.care);
    expect(dayAfter.streak).toBe(1);
    // The 18th is not: without a check-in, its deadline costs care.
    const later = await farmOf(p, T0 + 2 * DAY + HOUR);
    expect(slot(later).care).toBeLessThan(before.care);
  });

  it('are in the session as dates, and new ones reach every process', async () => {
    const p = await newPlayer();
    const session = async () => (await api('GET', '/v1/session', { token: p.token, now: T0 })).body.rules.overrides.checkin;
    expect((await session()).daysOff).toEqual([]);
    await put({ days: [{ day: '2026-12-24' }, { day: '2026-12-25' }] });
    expect((await session()).daysOff).toEqual([{ kind: 'dates', days: ['2026-12-24', '2026-12-25'] }]);
    // Days more than 366 days ahead come later.
    await put({ days: [{ day: '2028-12-25' }] });
    expect((await session()).daysOff).toEqual([{ kind: 'dates', days: ['2026-12-24', '2026-12-25'] }]);

    // Another server process imports a day: this one hears of it (NOTIFY) and reads the table again.
    await db().transaction(async (tx) => {
      await tx.insert(schema.daysOff).values({ day: '2026-12-31', name: null });
      await announce(tx, EVERYONE, { type: 'rules' });
    });
    await vi.waitFor(async () => expect((await session()).daysOff).toEqual([{ kind: 'dates', days: ['2026-12-24', '2026-12-25', '2026-12-31'] }]));
  });

  it('take the mode and the deadline from the environment', () => {
    expect(checkinFromEnv({})).toEqual({ source: 'external', noCheckin: 'miss', deadline: '08:00' });
    expect(checkinFromEnv({ CHECKIN_NO_CHECKIN: 'skip', CHECKIN_DEADLINE: 'none' })).toEqual({ source: 'external', noCheckin: 'skip' });
    expect(checkinFromEnv({ CHECKIN_NO_CHECKIN: ' Skip ', CHECKIN_DEADLINE: '07:30' })).toEqual({ source: 'external', noCheckin: 'skip', deadline: '07:30' });
    expect(() => checkinFromEnv({ CHECKIN_NO_CHECKIN: 'maybe' })).toThrow(/CHECKIN_NO_CHECKIN/);
    expect(() => checkinFromEnv({ CHECKIN_DEADLINE: '8am' })).toThrow(/CHECKIN_DEADLINE/);

    // Without a deadline nothing is late: a check-in at 20:00 counts.
    const rules = presets.dailyCheckin(overridesFromEnv({ CHECKIN_DEADLINE: 'none' }));
    const rng = seededRng('env');
    const farm = createFarm({ userId: 'u1', timezone: 'Asia/Ho_Chi_Minh', now: T0, rng });
    const r = apply(farm, { type: 'checkin' }, { rules, now: Date.UTC(2026, 11, 16, 13), rng, origin: 'system' });
    expect(r.state.checkins).toEqual([expect.objectContaining({ day: '2026-12-16', onTime: true })]);
    // With 'skip', a day without one is skipped, not missed.
    const skip = presets.dailyCheckin(overridesFromEnv({ CHECKIN_NO_CHECKIN: 'skip' }));
    const s = apply(r.state, { type: 'checkin' }, { rules: skip, now: Date.UTC(2026, 11, 18, 0, 30), rng, origin: 'system' });
    expect(s.events.map((e) => e.type)).toContain('skippedDay');
    expect(s.events.map((e) => e.type)).not.toContain('missedDay');
  });
});
