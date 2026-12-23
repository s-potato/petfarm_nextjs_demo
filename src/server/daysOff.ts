// Days off: the ones in code (CODE_DAYS_OFF) and the ones imported into the days_off table, one calendar
// for the whole server. Each process keeps the table in memory and reads it again when any process
// imports days (Postgres NOTIFY), so every request plays by the same days off.
import type { DataDayRule, DayRule } from '@petfarm/core';
import { addDays, dayKey } from '@petfarm/core';
import { expandDayRules } from '@petfarm/core/server';
import { and, asc, gte, lte, sql } from 'drizzle-orm';
import { db, schema } from './db';
import { EVERYONE, announce, onRulesChanged } from './events';
import { ApiError } from './http';
import { CODE_DAYS_OFF, SERVER_RULES, rules } from './rules';

// Per module, as `rules` is: when the dev server reloads the modules, the new rules load the days again.
const cache: { loaded: Promise<void> | null; watching: boolean } = { loaded: null, watching: false };

/** Puts the current days off into the shared rules. */
function use(days: string[]): void {
  const imported: DayRule[] = days.length ? [{ kind: 'dates', days }] : [];
  rules.checkin!.daysOff = [...CODE_DAYS_OFF, ...imported];
}

/** Reads the table once per process (and again after a change). Called before every request. */
export function loadDaysOff(): Promise<void> {
  cache.loaded ??= (async () => {
    if (!cache.watching) {
      await onRulesChanged(forgetDaysOff);
      cache.watching = true;
    }
    const rows = await db().select({ day: schema.daysOff.day }).from(schema.daysOff).orderBy(asc(schema.daysOff.day));
    use(rows.map((r) => r.day));
  })().catch((e: unknown) => {
    cache.loaded = null;
    throw e;
  });
  return cache.loaded;
}

/** The next loadDaysOff() reads the table again. */
export function forgetDaysOff(): void {
  cache.loaded = null;
}

/** The rules the session sends: functions in the days off become the dates they give around today. */
export function sessionRules(timezone: string, now: number) {
  const today = dayKey(now, timezone);
  const daysOff: DataDayRule[] = expandDayRules(rules.checkin?.daysOff ?? [], addDays(today, -14), addDays(today, 366));
  return {
    preset: SERVER_RULES.preset,
    overrides: { ...SERVER_RULES.overrides, checkin: { ...SERVER_RULES.overrides.checkin, daysOff } },
  };
}

// ---------------------------------------------------------------- the table

export interface DayOff {
  day: string;
  name: string | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (d: string) => ISO.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** At most this many days in one import. */
export const MAX_IMPORT = 1000;

/** The imported days, all or one year's. */
export async function listDaysOff(year?: number): Promise<DayOff[]> {
  const d = schema.daysOff;
  const q = db().select({ day: d.day, name: d.name }).from(d);
  return year ? q.where(and(gte(d.day, `${year}-01-01`), lte(d.day, `${year}-12-31`))).orderBy(asc(d.day)) : q.orderBy(asc(d.day));
}

/**
 * Saves days off; with `replaceYear`, that year's days are first removed (every day given must be in
 * it). Open overlays hear of it (the `rules` event) and read their session again.
 */
export async function importDaysOff(days: DayOff[], replaceYear: number | null): Promise<{ saved: number; removed: number }> {
  if (days.length > MAX_IMPORT) throw new ApiError(400, 'invalid', `at most ${MAX_IMPORT} days at a time`);
  for (const x of days) {
    if (!realDay(x.day)) throw new ApiError(400, 'invalid', `not a day: ${x.day}`);
    if (replaceYear !== null && !x.day.startsWith(`${replaceYear}-`)) throw new ApiError(400, 'invalid', `${x.day} is not in ${replaceYear}`);
  }
  // One row per day: the last name given wins.
  const unique = [...new Map(days.map((x) => [x.day, { day: x.day, name: x.name?.trim().slice(0, 120) || null }])).values()];
  const result = await db().transaction(async (tx) => {
    const d = schema.daysOff;
    let removed = 0;
    if (replaceYear !== null) {
      removed = (await tx.delete(d).where(and(gte(d.day, `${replaceYear}-01-01`), lte(d.day, `${replaceYear}-12-31`))).returning({ day: d.day })).length;
    }
    if (unique.length) {
      await tx.insert(d).values(unique).onConflictDoUpdate({ target: d.day, set: { name: sql`excluded.name` } });
    }
    await announce(tx, EVERYONE, { type: 'rules' });
    return { saved: unique.length, removed };
  });
  forgetDaysOff();
  return result;
}
