// The rules this server plays by. The session sends the same preset and overrides to the overlay,
// so its screens match (cooldowns, the check-in deadline, garden size, the daily fight count).
import type { DeepPartial, Rules } from '@petfarm/core';
import { presets } from '@petfarm/core';

const overrides: DeepPartial<Rules> = {
  // Check-ins come from an outside system (POST /api/v1/checkins); on time means by 08:00.
  checkin: { source: 'external', deadline: '08:00' },
  care: {
    // A missed day can also hit a chicken in the garden or storage, so hiding them there doesn't help.
    collateral: { enabled: true, emptySlotRedirect: true },
    // Three days in a row heals a chicken.
    streakHeal: { enabled: true },
  },
  // A won fight against a player: 1 fight point and 1 feather from their basket, once per player a day.
  ranking: { battlePointsPerWin: 1, rewardOncePerOpponentPerDay: true, stealOnWin: 1 },
};

export const SERVER_RULES = { preset: 'dailyCheckin' as const, overrides };

export const rules: Rules = presets.dailyCheckin(overrides);
