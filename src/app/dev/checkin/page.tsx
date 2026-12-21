import { checkinStatus } from '@petfarm/core/server';
import { desc, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { db, schema } from '@/server/db';
import { rules } from '@/server/rules';
import { CheckinForm } from './form';

export const dynamic = 'force-dynamic';

const STATUS = { cared: 'Checked in on time', waiting: 'Not yet', missed: 'Missed' } as const;

/** Plays the outside check-in system during development. Not there in production. */
export default async function DevCheckin() {
  if (process.env.NODE_ENV === 'production') notFound();
  const now = Date.now();
  const players = await db()
    .select({ name: schema.users.displayName, id: schema.users.checkinId, state: schema.farms.state })
    .from(schema.users).innerJoin(schema.farms, eq(schema.farms.userId, schema.users.id))
    .orderBy(desc(schema.farms.updatedAt)).limit(20);
  return (
    <main>
      <h1>Check-in simulator</h1>
      <p className="lead">
        Stands in for the outside system that checks players in. In production that system calls{' '}
        <code>POST /api/v1/checkins</code> with <code>CHECKIN_API_KEY</code>, and this page doesn&apos;t exist.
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
                  <td className={s === 'cared' ? 'ok' : s === 'missed' ? 'late' : ''}>{STATUS[s]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="note"><a href="/">Back to the farm</a></p>
    </main>
  );
}
