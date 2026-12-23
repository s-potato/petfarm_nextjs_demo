import { z } from 'zod';
import { requireAdminKey } from '@/server/auth';
import { importDaysOff, listDaysOff, MAX_IMPORT } from '@/server/daysOff';
import { ApiError, route } from '@/server/http';
import { parseIcs } from '@/server/ics';

export const dynamic = 'force-dynamic';

const year = z.coerce.number().int().min(2000).max(2200);
/** An import is at most this big. */
const MAX_BYTES = 512 * 1024;

const jsonBody = z.object({
  days: z.array(z.object({ day: z.string().max(10), name: z.string().max(200).nullish() })).max(MAX_IMPORT),
});

function yearParam(req: Request, name: string): number | null {
  const v = new URL(req.url).searchParams.get(name);
  if (v === null || v === '') return null;
  const r = year.safeParse(v);
  if (!r.success) throw new ApiError(400, 'invalid', `${name}: a year`);
  return r.data;
}

/** The imported days off (public): all, or ?year=2027. */
export const GET = route(async (req) => ({ days: await listDaysOff(yearParam(req, 'year') ?? undefined) }));

/**
 * Imports days off (ADMIN_API_KEY): JSON `{ days: [{ day, name }] }`, or an .ics file (all-day events).
 * ?replace=2027 first removes that year's days.
 */
export const PUT = route(async (req) => {
  requireAdminKey(req);
  const replace = yearParam(req, 'replace');
  const text = await req.text();
  if (text.length > MAX_BYTES) throw new ApiError(400, 'invalid', 'the body is over 512 KB');
  const type = req.headers.get('content-type') ?? '';
  let days: { day: string; name: string | null }[];
  let skipped = 0;
  if (type.includes('text/calendar') || /^\s*BEGIN:VCALENDAR/i.test(text)) {
    const ics = parseIcs(text);
    days = ics.days;
    skipped = ics.skipped;
  } else {
    let data: unknown;
    try {
      data = JSON.parse(text || '{}');
    } catch {
      throw new ApiError(400, 'invalid', 'the body is neither JSON nor an .ics file');
    }
    const r = jsonBody.safeParse(data);
    if (!r.success) throw new ApiError(400, 'invalid', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    days = r.data.days.map((d) => ({ day: d.day, name: d.name ?? null }));
  }
  return { ...(await importDaysOff(days, replace)), skipped };
});
