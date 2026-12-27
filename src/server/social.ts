// What players see of each other: opponents to fight, the player search, rankings, garden visits, and fight news.
import type { InboxEntry, OpponentSummary, PublicChicken, RankingRow, SocialAdapter } from '@petfarm/core';
import { addDays, dayKey } from '@petfarm/core';
import { gardenView, publicChicken, settle, teamSnapshot, totalLevel } from '@petfarm/core/server';
import { and, asc, count, desc, eq, gt, gte, ilike, lt, ne, or } from 'drizzle-orm';
import type { User } from './auth';
import { db, schema } from './db';
import { endLateFights } from './battles';
import { announce } from './events';
import { dayOf, readFarms, saveFarm } from './farms';
import { notFound } from './http';
import { rules } from './rules';

const HOUR = 3600_000;
/** Fight news is kept this long. */
const INBOX_MS = 7 * 24 * HOUR;

/**
 * Brings farms nobody has opened for an hour up to date, a batch at a time, so rankings and opponent
 * lists count the deaths and missed days of players who are away. Farms in use are skipped.
 */
export async function settleIdleFarms(now: number, batch = 100): Promise<number> {
  await endLateFights(now);
  return db().transaction(async (tx) => {
    const f = schema.farms;
    const rows = await tx.select({ userId: f.userId, rev: f.rev, state: f.state }).from(f)
      .where(lt(f.checkedAt, new Date(now - HOUR))).orderBy(asc(f.checkedAt)).limit(batch)
      .for('update', { skipLocked: true });
    for (const farm of rows) {
      const r = settle(farm.state, now, rules);
      if (r.events.length) {
        const saved = await saveFarm(tx, farm, r.state, now);
        await announce(tx, farm.userId, { type: 'farm', rev: saved.rev });
      } else {
        await tx.update(f).set({ checkedAt: new Date(now) }).where(eq(f.userId, farm.userId));
      }
    }
    return rows.length;
  });
}

/** A farm's fighting team as others see it. */
function teamOf(state: Parameters<typeof teamSnapshot>[0]): PublicChicken[] {
  return teamSnapshot(state, rules)
    .map((t) => state.chickens.find((c) => c.id === t.id))
    .filter((c) => !!c)
    .map((c) => publicChicken(c, rules));
}

/** Players to fight: others with a team who checked in on time in the last week. */
export async function listOpponents(user: User, now: number): Promise<OpponentSummary[]> {
  await settleIdleFarms(now);
  const f = schema.farms;
  const cutoff = addDays(dayKey(now, 'UTC'), -8);
  const rows = await db().select({ id: f.userId, name: schema.users.displayName })
    .from(f).innerJoin(schema.users, eq(schema.users.id, f.userId))
    .where(and(ne(f.userId, user.id), eq(f.hasTeam, true), gte(f.lastOnTimeDay, cutoff)))
    .orderBy(desc(f.totalLevel)).limit(30);
  return summaries(user, rows, now, false);
}

/** The search text is cut to this length. */
const SEARCH_MAX = 50;

/**
 * Players whose name contains `q` (any case) or whose Check-in ID is `q`: at most 20, never the player
 * asking. Players without a team are found too, to visit or trade with.
 */
export async function searchPlayers(user: User, q: string, now: number): Promise<OpponentSummary[]> {
  const text = q.trim().slice(0, SEARCH_MAX);
  if (!text) return [];
  const u = schema.users;
  // % and _ in the text match themselves.
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db().select({ id: u.id, name: u.displayName })
    .from(u).innerJoin(schema.farms, eq(schema.farms.userId, u.id))
    .where(and(ne(u.id, user.id), or(ilike(u.displayName, like), eq(u.checkinId, text.toUpperCase()))))
    .orderBy(desc(schema.farms.totalLevel), asc(u.createdAt)).limit(20);
  return summaries(user, rows, now, true);
}

/** Rows for the player lists: team, record, total level, and whether a win already paid today. */
async function summaries(user: User, rows: { id: string; name: string }[], now: number, keepNoTeam: boolean): Promise<OpponentSummary[]> {
  const farms = await readFarms([user.id, ...rows.map((r) => r.id)], now);
  const me = farms.get(user.id);
  const paid = new Set(me
    ? (await db().select({ id: schema.battles.defenderId }).from(schema.battles)
      .where(and(eq(schema.battles.attackerId, user.id), eq(schema.battles.rewardDay, dayOf(me.state, now))))).map((r) => r.id)
    : []);
  return rows.flatMap((r) => {
    const s = farms.get(r.id)?.state;
    if (!s) return [];
    const team = teamOf(s);
    if (team.length === 0 && !keepNoTeam) return [];
    return [{
      userId: r.id, displayName: r.name, totalLevel: totalLevel(s), wins: s.battles.wins, losses: s.battles.losses,
      team, paidToday: paid.has(r.id),
    }];
  });
}

/** The top 50 by total level or fight points, and the player's own row. Equal values share a rank; 0 isn't ranked. */
export async function rankings(user: User, by: 'level' | 'battle', now: number): Promise<{ top: RankingRow[]; me: RankingRow | null }> {
  await settleIdleFarms(now);
  const f = schema.farms;
  const col = by === 'level' ? f.totalLevel : f.battlePoints;
  const rows = await db().select({ userId: f.userId, displayName: schema.users.displayName, value: col, wins: f.wins, losses: f.losses })
    .from(f).innerJoin(schema.users, eq(schema.users.id, f.userId))
    .where(gt(col, 0)).orderBy(desc(col), asc(schema.users.createdAt)).limit(50);
  const top: RankingRow[] = [];
  rows.forEach((r, i) => {
    const prev = top[i - 1];
    top.push({ ...r, rank: prev && prev.value === r.value ? prev.rank : i + 1 });
  });
  const [mine] = await db().select({ value: col, wins: f.wins, losses: f.losses }).from(f).where(eq(f.userId, user.id)).limit(1);
  // Nothing to rank yet: no row, as in the list and in garden visits.
  if (!mine || mine.value <= 0) return { top, me: null };
  return { top, me: { rank: await rankOf(by, mine.value), userId: user.id, displayName: user.displayName, ...mine } };
}

/** 1 + the number of players ahead. */
async function rankOf(by: 'level' | 'battle', value: number): Promise<number> {
  const col = by === 'level' ? schema.farms.totalLevel : schema.farms.battlePoints;
  const [ahead] = await db().select({ n: count() }).from(schema.farms).where(gt(col, value));
  return (ahead?.n ?? 0) + 1;
}

/** Another player's garden, read-only: no genes, training, friendship or feather basket. */
export async function visitGarden(userId: string, now: number): Promise<Awaited<ReturnType<SocialAdapter['garden']>>> {
  const [u] = await db().select({ displayName: schema.users.displayName }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  const farm = u ? (await readFarms([userId], now)).get(userId) : undefined;
  if (!u || !farm) throw notFound('player');
  const s = farm.state;
  const level = totalLevel(s);
  return {
    displayName: u.displayName, ...gardenView(s, rules),
    wins: s.battles.wins, losses: s.battles.losses, totalLevel: level, battlePoints: s.battles.points,
    // Places in the two rankings (none with nothing to rank).
    ranks: {
      level: level > 0 ? await rankOf('level', level) : null,
      battle: s.battles.points > 0 ? await rankOf('battle', s.battles.points) : null,
    },
  };
}

/** Fights other players started against this player's garden, newest first. */
export async function inbox(user: User, now: number): Promise<{ entries: InboxEntry[]; unseen: number }> {
  await endLateFights(now, user.id);
  const b = schema.battles;
  const rows = await db().select({
    battleId: b.id, attackerId: b.attackerId, attackerName: schema.users.displayName, result: b.result, stolen: b.stolen, endedAt: b.endedAt,
  }).from(b).innerJoin(schema.users, eq(schema.users.id, b.attackerId))
    .where(and(eq(b.defenderId, user.id), eq(b.mode, 'real'), eq(b.status, 'ended'), gt(b.endedAt, new Date(now - INBOX_MS))))
    .orderBy(desc(b.endedAt)).limit(50);
  const seenAt = user.inboxSeenAt?.getTime() ?? 0;
  const entries: InboxEntry[] = rows.map((r) => ({
    battleId: r.battleId,
    attacker: { userId: r.attackerId, displayName: r.attackerName },
    // The attacker's result, turned round: the garden lost when the attacker won.
    result: r.result === 'won' ? 'lost' : 'won',
    feathersTaken: r.stolen,
    at: r.endedAt!.getTime(),
    seen: r.endedAt!.getTime() <= seenAt,
  }));
  return { entries, unseen: entries.filter((e) => !e.seen).length };
}

export async function markInboxSeen(user: User, now: number): Promise<void> {
  await db().update(schema.users).set({ inboxSeenAt: new Date(now) }).where(eq(schema.users.id, user.id));
}
