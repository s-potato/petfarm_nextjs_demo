import type { CheckinStatus } from '@petfarm/core';
import { addDays, dayKey } from '@petfarm/core';
import { checkinStatus, expandDayRules } from '@petfarm/core/server';
import { desc, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { db, schema } from '@/server/db';
import { listDaysOff, loadDaysOff } from '@/server/daysOff';
import { rules } from '@/server/rules';
import { CheckinForm } from './form';

export const dynamic = 'force-dynamic';

const STATUS: Record<CheckinStatus, string> = {
  cared: 'Checked in on time', waiting: 'Not yet', missed: 'Missed', skipped: 'No check-in (nothing lost)', dayOff: 'Day off',
};

/** Plays the outside check-in system during development. Not there in production. */
export default async function DevCheckin() {
  if (process.env.NODE_ENV === 'production') notFound();
  await loadDaysOff();
  const now = Date.now();
  // The next 60 days off (in UTC days), with the names of imported ones.
  const today = dayKey(now, 'UTC');
  const names = new Map((await listDaysOff()).map((d) => [d.day, d.name]));
  const upcoming = expandDayRules(rules.checkin?.daysOff ?? [], today, addDays(today, 60))
    .flatMap((r) => (r.kind === 'dates' ? r.days : []))
    .filter((d, i, all) => all.indexOf(d) === i).sort();
  const ci = rules.checkin!;
  const players = await db()
    .select({ name: schema.users.displayName, id: schema.users.checkinId, state: schema.farms.state })
    .from(schema.users).innerJoin(schema.farms, eq(schema.farms.userId, schema.users.id))
    .orderBy(desc(schema.farms.updatedAt)).limit(50);
  return (
    <main>
      <h1>Check-in simulator</h1>
      <p className="lead">
        Stands in for the outside system that checks players in. In production that system calls{' '}
        <code>POST /api/v1/checkins</code> with <code>CHECKIN_API_KEY</code>, and this page doesn&apos;t exist.
      </p>
      <p className="note">
        {ci.deadline ? <>On time means by <b>{ci.deadline}</b> in the player&apos;s timezone. </> : <>No deadline: any check-in that day counts. </>}
        {ci.noCheckin === 'skip' ? 'A day without a check-in costs nothing (CHECKIN_NO_CHECKIN=skip).' : 'A day without a check-in is a missed day (CHECKIN_NO_CHECKIN=miss).'}
      </p>
      <CheckinForm ids={players.map((p) => p.id)} />
      <h2>Players</h2>
      {players.length === 0 ? <p className="note">No players yet: open the farm on the <a href="/">home page</a>.</p> : (
        <table>
          <thead><tr><th>Player</th><th>Check-in ID</th><th>Today</th></tr></thead>
          <tbody>
            {players.map((p) => {
              const s = checkinStatus(p.state, rules, now).status;
              return (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td><code>{p.id}</code></td>
                  <td className={s === 'cared' || s === 'dayOff' ? 'ok' : s === 'missed' ? 'late' : ''}>{STATUS[s]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <h2>Days off</h2>
      {upcoming.length === 0 ? (
        <p className="note">None in the next 60 days. Import some with <code>PUT /api/v1/days-off</code> and <code>ADMIN_API_KEY</code>.</p>
      ) : (
        <table>
          <thead><tr><th>Day</th><th>Name</th></tr></thead>
          <tbody>{upcoming.map((d) => <tr key={d}><td><code>{d}</code></td><td>{names.get(d) ?? ''}</td></tr>)}</tbody>
        </table>
      )}
      <p className="note"><a href="/dev/accounts">Sample players</a> · <a href="/">Back to the farm</a></p>
    </main>
  );
}
