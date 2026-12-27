'use server';
// The check-in simulator's action: records a check-in the way POST /api/v1/checkins does, without the key.
import { refresh } from 'next/cache';
import { recordCheckin } from '@/server/checkins';
import { ApiError } from '@/server/http';

export interface CheckinState {
  ok: boolean;
  text: string;
}

export async function checkIn(_prev: CheckinState | null, form: FormData): Promise<CheckinState> {
  if (process.env.NODE_ENV === 'production') return { ok: false, text: 'Not available in production.' };
  const id = String(form.get('checkinId') ?? '').trim();
  if (!id) return { ok: false, text: 'Enter a Check-in ID.' };
  try {
    const r = await recordCheckin(id, Date.now());
    refresh();
    const when = r.onTime ? 'on time' : 'late (counts as a missed day)';
    return { ok: true, text: r.repeated ? `${id} already checked in on ${r.day} (${when}).` : `${id} checked in for ${r.day}: ${when}.` };
  } catch (e) {
    if (e instanceof ApiError && e.code === 'notFound') return { ok: false, text: `No player has the Check-in ID ${id}.` };
    throw e;
  }
}
