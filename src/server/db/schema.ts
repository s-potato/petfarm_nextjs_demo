// The farm itself is one JSON document (FarmState), changed only through @petfarm/core. The columns
// beside it are copies kept for queries (rankings, opponents); saveFarm() refreshes them.
import type { FarmState, TradeOffer } from '@petfarm/core';
import { boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** sha256 of the session token; the token itself is never stored. */
  tokenHash: text('token_hash').notNull().unique(),
  /** What the outside check-in system knows the player by (PF-XXXXX). */
  checkinId: text('checkin_id').notNull().unique(),
  displayName: text('display_name').notNull(),
  timezone: text('timezone').notNull(),
  /** Fight news up to this time has been read. */
  inboxSeenAt: at('inbox_seen_at'),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const farms = pgTable('farms', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  state: jsonb('state').$type<FarmState>().notNull(),
  /** Goes up with every saved change. */
  rev: integer('rev').notNull().default(1),
  /** When the farm was last brought up to date (rankings settle farms that haven't been for a while). */
  checkedAt: at('checked_at').notNull(),
  totalLevel: integer('total_level').notNull().default(0),
  battlePoints: integer('battle_points').notNull().default(0),
  wins: integer('wins').notNull().default(0),
  losses: integer('losses').notNull().default(0),
  /** At least one living chicken to fight with. */
  hasTeam: boolean('has_team').notNull().default(false),
  /** The last day with an on-time check-in (YYYY-MM-DD, the farm's timezone). */
  lastOnTimeDay: text('last_on_time_day'),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [
  index('farms_total_level').on(t.totalLevel),
  index('farms_battle_points').on(t.battlePoints),
  index('farms_checked_at').on(t.checkedAt),
]);

export const tradeOffers = pgTable('trade_offers', {
  id: uuid('id').primaryKey(),
  kind: text('kind').$type<TradeOffer['kind']>().notNull(),
  status: text('status').$type<TradeOffer['status']>().notNull(),
  creatorId: uuid('creator_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  targetId: uuid('target_id').references(() => users.id, { onDelete: 'cascade' }),
  responderId: uuid('responder_id').references(() => users.id, { onDelete: 'set null' }),
  /** The offer as @petfarm/core keeps it. */
  offer: jsonb('offer').$type<TradeOffer>().notNull(),
  createdAt: at('created_at').notNull(),
  updatedAt: at('updated_at').notNull(),
}, (t) => [
  index('trade_offers_status').on(t.status),
  index('trade_offers_creator').on(t.creatorId),
  index('trade_offers_target').on(t.targetId),
  index('trade_offers_responder').on(t.responderId),
]);

/** Every fight started. The fight itself lives in the attacker's farm (FarmState.battle) while it runs. */
export const battles = pgTable('battles', {
  id: text('id').primaryKey(),
  attackerId: uuid('attacker_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  defenderId: uuid('defender_id').references(() => users.id, { onDelete: 'cascade' }),
  mode: text('mode').$type<'real' | 'practice'>().notNull(),
  opponent: text('opponent').$type<'bot' | 'player'>().notNull(),
  /** The attacker's day when the fight started. */
  day: text('day').notNull(),
  status: text('status').$type<'active' | 'ended'>().notNull(),
  /** The attacker's result. */
  result: text('result').$type<'won' | 'lost'>(),
  stolen: integer('stolen').notNull().default(0),
  points: integer('points').notNull().default(0),
  /** Set on a paid win: one paid win per attacker, defender and day. */
  rewardDay: text('reward_day'),
  createdAt: at('created_at').notNull(),
  endedAt: at('ended_at'),
}, (t) => [
  uniqueIndex('battles_one_paid_win').on(t.attackerId, t.defenderId, t.rewardDay),
  index('battles_defender').on(t.defenderId, t.endedAt),
  index('battles_attacker').on(t.attackerId, t.createdAt),
]);

/** Imported days off (PUT /api/v1/days-off): no check-in is needed on them. One calendar for the whole server. */
export const daysOff = pgTable('days_off', {
  /** YYYY-MM-DD, in each player's own timezone. */
  day: date('day', { mode: 'string' }).primaryKey(),
  name: text('name'),
});
