// The rules this server plays by. The session sends the same preset and overrides to the overlay,
// so its screens match (cooldowns, the check-in deadline, garden size, the daily fight count).
import type { DayRule, DeepPartial, Rules } from '@petfarm/core';
import { presets } from '@petfarm/core';

/**
 * Days off set in code: any DayRule, functions included, e.g. `{ kind: 'weekdays', days: [6, 7] }` or
 * `(year) => holidaysOf(year)`. Days imported through PUT /api/v1/days-off are added to these
 * (src/server/daysOff.ts).
 */
export const CODE_DAYS_OFF: DayRule[] = [];

type Env = Record<string, string | undefined>;

/** The check-in settings from the environment: CHECKIN_NO_CHECKIN and CHECKIN_DEADLINE. */
export function checkinFromEnv(env: Env = process.env): { source: 'external'; noCheckin: 'miss' | 'skip'; deadline?: string } {
  const mode = (env.CHECKIN_NO_CHECKIN ?? '').trim().toLowerCase() || 'miss';
  if (mode !== 'miss' && mode !== 'skip') throw new Error(`CHECKIN_NO_CHECKIN must be "miss" or "skip", not "${mode}"`);
  const deadline = (env.CHECKIN_DEADLINE ?? '').trim() || '08:00';
  if (deadline.toLowerCase() === 'none') return { source: 'external', noCheckin: mode };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(deadline)) throw new Error(`CHECKIN_DEADLINE must be HH:MM or "none", not "${deadline}"`);
  return { source: 'external', noCheckin: mode, deadline };
}

/** The preset's overrides: JSON only, as the session sends them (days off are added per session). */
export function overridesFromEnv(env: Env = process.env) {
  return {
    // Check-ins come from an outside system (POST /api/v1/checkins). By default, on time means by 08:00,
    // and a day without one is a missed day.
    checkin: checkinFromEnv(env),
    care: {
      // A missed day can also hit a chicken in the garden or storage, so hiding them there doesn't help.
      collateral: { enabled: true, emptySlotRedirect: true },
      // Three days in a row heals a chicken.
      streakHeal: { enabled: true },
    },
    // Practice against the bot or another player's garden: it changes nothing.
    battle: { practice: { opponents: ['bot', 'player'] } },
    // A won fight against a player: 1 fight point and 1 feather from their basket, once per player a day.
    ranking: { battlePointsPerWin: 1, rewardOncePerOpponentPerDay: true, stealOnWin: 1 },
  } satisfies DeepPartial<Rules>;
}

const overrides = overridesFromEnv();

export const SERVER_RULES = { preset: 'dailyCheckin' as const, overrides };

/**
 * The rules every request plays by. `checkin.daysOff` starts with CODE_DAYS_OFF; loadDaysOff() puts the
 * imported days in too before each request.
 */
export const rules: Rules = presets.dailyCheckin({ ...overrides, checkin: { ...overrides.checkin, daysOff: CODE_DAYS_OFF } });
