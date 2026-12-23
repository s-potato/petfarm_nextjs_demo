// Reads days off from an iCalendar (.ics) file: all-day events, each day of an event over several days.

export interface IcsDays {
  days: { day: string; name: string | null }[];
  /** Events left out: not all-day, repeating (RRULE), cancelled, or longer than MAX_SPAN days. */
  skipped: number;
}

/** A longer all-day event is more likely a season or a term than a holiday: it is skipped. */
const MAX_SPAN = 60;

const unescape = (v: string) => v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c)).trim();

/** YYYYMMDD → YYYY-MM-DD, or null when it isn't a real date. */
function dateOf(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(iso) ? iso : null;
}

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function parseIcs(text: string): IcsDays {
  // Long lines are folded: a line that starts with a space or tab goes on the one before.
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const days: IcsDays['days'] = [];
  let skipped = 0;
  let ev: Map<string, { params: string; value: string }> | null = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT$/i.test(line)) {
      ev = new Map();
      continue;
    }
    if (/^END:VEVENT$/i.test(line)) {
      if (ev) {
        const got = eventDays(ev);
        if (got) days.push(...got);
        else skipped++;
      }
      ev = null;
      continue;
    }
    if (!ev) continue;
    const m = /^([A-Za-z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (m) ev.set(m[1]!.toUpperCase(), { params: m[2]!.toUpperCase(), value: m[3]! });
  }
  return { days, skipped };
}

function eventDays(ev: Map<string, { params: string; value: string }>): IcsDays['days'] | null {
  if (ev.has('RRULE') || /^CANCELLED$/i.test(ev.get('STATUS')?.value.trim() ?? '')) return null;
  const start = ev.get('DTSTART');
  // All-day: VALUE=DATE, or a bare date.
  const first = start ? dateOf(start.value) : null;
  if (!first) return null;
  const endRaw = ev.get('DTEND');
  let end = endRaw ? dateOf(endRaw.value) : null; // exclusive
  if (endRaw && !end) return null;
  if (!end) {
    const d = /^P(?:(\d+)W)?(?:(\d+)D)?$/i.exec(ev.get('DURATION')?.value.trim() ?? '');
    const n = d ? Number(d[1] ?? 0) * 7 + Number(d[2] ?? 0) : 1;
    end = first;
    for (let i = 0; i < Math.max(1, n); i++) end = nextDay(end);
  }
  const name = ev.has('SUMMARY') ? unescape(ev.get('SUMMARY')!.value) || null : null;
  const out: IcsDays['days'] = [];
  for (let d = first; d < end; d = nextDay(d)) {
    out.push({ day: d, name });
    if (out.length > MAX_SPAN) return null;
  }
  return out.length ? out : [{ day: first, name }];
}
