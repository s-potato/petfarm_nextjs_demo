'use client';
import { useActionState, useSyncExternalStore } from 'react';
import type { CheckinState } from '../checkin/actions';
import { checkIn } from '../checkin/actions';
import type { SeedState } from './actions';
import { makeSamples } from './actions';

/** Where the overlay keeps its player (TOKEN_KEY of @petfarm/overlay; importing it here would load the overlay). */
const TOKEN = 'petfarm_token';
/** This browser's own player, kept while it plays as a sample. */
const OWN = 'petfarm_dev_own_token';
const isSample = (token: string | null) => !!token?.startsWith('pf_seed_');

const watch = (changed: () => void) => {
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
};
const useStored = (key: string) => useSyncExternalStore(watch, () => localStorage.getItem(key), () => null);

function play(token: string): void {
  const now = localStorage.getItem(TOKEN);
  if (now && !isSample(now)) localStorage.setItem(OWN, now);
  localStorage.setItem(TOKEN, token);
  location.assign('/');
}

export function SeedButton({ made }: { made: boolean }) {
  const [state, action, pending] = useActionState<SeedState | null>(makeSamples, null);
  return (
    <form action={action}>
      <button type="submit" className="primary" disabled={pending}>
        {pending ? 'Đang tạo (vài giây)…' : made ? 'Làm mới dữ liệu mẫu' : 'Tạo dữ liệu mẫu'}
      </button>
      {state && !pending && <p className={state.ok ? 'ok' : 'late'} role="status">{state.text}</p>}
    </form>
  );
}

export function PlayButton({ token, name }: { token: string; name: string }) {
  const current = useStored(TOKEN) === token;
  return (
    <button type="button" className={current ? 'primary' : ''} onClick={() => play(token)} aria-label={`Vào chơi: ${name}`}>
      {current ? 'Đang chơi' : 'Vào chơi'}
    </button>
  );
}

export function CheckinButton({ id, name }: { id: string; name: string }) {
  const [state, action, pending] = useActionState<CheckinState | null, FormData>(checkIn, null);
  return (
    <form action={action}>
      <input type="hidden" name="checkinId" value={id} />
      <button type="submit" disabled={pending} aria-label={`Điểm danh: ${name}`}>Điểm danh</button>
      {state && !state.ok && <p className="late" role="status">{state.text}</p>}
    </form>
  );
}

/** Back to the player this browser had before it tried a sample. */
export function OwnPlayer() {
  const own = useStored(OWN);
  const token = useStored(TOKEN);
  if (!own || !isSample(token)) return null;
  return <p><button type="button" onClick={() => play(own)}>Về người chơi của tôi</button></p>;
}
