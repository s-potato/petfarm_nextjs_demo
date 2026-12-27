import type { CheckinStatus } from '@petfarm/core';
import { checkinStatus } from '@petfarm/core/server';
import { eq, inArray } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { HOME_ZONE, SAMPLES, SAMPLE_IDS, localClock, madeAt } from '@/server/dev/accounts';
import { loadDaysOff } from '@/server/daysOff';
import { db, schema } from '@/server/db';
import { rules } from '@/server/rules';
import { CheckinButton, OwnPlayer, PlayButton, SeedButton } from './client';

export const dynamic = 'force-dynamic';

const STATUS: Record<CheckinStatus, string> = {
  cared: 'Đã điểm danh', waiting: 'Chưa điểm danh', missed: 'Bị lỡ', skipped: 'Không điểm danh', dayOff: 'Ngày nghỉ',
};

/** Sample players to try everything with, and a way to play as each. Not there in production. */
export default async function DevAccounts() {
  if (process.env.NODE_ENV === 'production') notFound();
  await loadDaysOff();
  const now = Date.now();
  const rows = await db()
    .select({ id: schema.users.id, tz: schema.users.timezone, createdAt: schema.users.createdAt, state: schema.farms.state })
    .from(schema.users).innerJoin(schema.farms, eq(schema.farms.userId, schema.users.id))
    .where(inArray(schema.users.id, [...SAMPLE_IDS]));
  const found = new Map(rows.map((r) => [r.id, r]));
  const first = found.get(SAMPLES[0]!.id);
  const made = first ? localClock(madeAt(first.createdAt.getTime()), HOME_ZONE) : null;
  const old = !!made && made.day !== localClock(now, HOME_ZONE).day;
  return (
    <main className="wide">
      <h1>Tài khoản mẫu</h1>
      <p className="lead">{SAMPLES.length} người chơi có sẵn để thử mọi thứ. Trang này chỉ có khi phát triển.</p>
      <div className="card">
        <SeedButton made={!!made} />
        {made && (
          <p className="note">
            Tạo lúc {made.time} ngày {made.day}.{' '}
            {old && <b className="late">Đã qua ngày mới, nên làm mới để đúng với mô tả.</b>}
          </p>
        )}
        <p className="note">
          Làm mới đưa các tài khoản mẫu về như lúc đầu. Người chơi khác giữ nguyên.
        </p>
      </div>
      <OwnPlayer />
      {made && (
        <ul className="samples">
          {SAMPLES.map((a) => {
            const r = found.get(a.id);
            if (!r) return null;
            const s = checkinStatus(r.state, rules, now).status;
            return (
              <li key={a.id}>
                <div className="who"><b>{a.name}</b><br /><code>{a.checkinId}</code></div>
                <div className="what">{a.what}</div>
                <div className="today">
                  <span className={s === 'cared' || s === 'dayOff' ? 'ok' : s === 'missed' ? 'late' : ''}>{STATUS[s]}</span>{' '}
                  <span className="note">{localClock(now, r.tz).time}</span>
                </div>
                <div className="acts">
                  <PlayButton token={a.token} name={a.name} />
                  {s === 'waiting' && <CheckinButton id={a.checkinId} name={a.name} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="note">
        Giờ bên cạnh trạng thái điểm danh là giờ của tài khoản: nhiều tài khoản ở múi giờ khác để lúc nào cũng còn kịp điểm danh.
        Muốn mở hai tài khoản cùng lúc, dùng thêm một cửa sổ ẩn danh.
      </p>
      <p className="note"><a href="/dev/checkin">Giả lập điểm danh</a> · <a href="/">Về trang chính</a></p>
    </main>
  );
}
