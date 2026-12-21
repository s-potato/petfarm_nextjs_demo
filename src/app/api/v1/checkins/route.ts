import { requireCheckinKey } from '@/server/auth';
import { recordCheckin } from '@/server/checkins';
import { body, now, route } from '@/server/http';
import { checkinBody } from '@/server/schemas';

export const dynamic = 'force-dynamic';

/** Called by the outside check-in system with CHECKIN_API_KEY, never by the overlay. */
export const POST = route(async (req) => {
  requireCheckinKey(req);
  const { checkinId } = await body(req, checkinBody);
  return recordCheckin(checkinId, now(req));
});
