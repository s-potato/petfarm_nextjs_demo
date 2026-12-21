'use client';
import { useActionState } from 'react';
import { checkIn } from './actions';
import type { CheckinState } from './actions';

export function CheckinForm({ ids }: { ids: string[] }) {
  const [state, action, pending] = useActionState<CheckinState | null, FormData>(checkIn, null);
  return (
    <div className="card">
      <form action={action} className="row">
        <label htmlFor="checkinId">Check-in ID</label>
        <input id="checkinId" name="checkinId" placeholder="PF-7K3QX" list="known-ids" autoComplete="off" required />
        <datalist id="known-ids">{ids.map((id) => <option key={id} value={id} />)}</datalist>
        <button type="submit" className="primary" disabled={pending}>Check in now</button>
      </form>
      {state && <p className={state.ok ? 'ok' : 'late'} role="status">{state.text}</p>}
    </div>
  );
}
