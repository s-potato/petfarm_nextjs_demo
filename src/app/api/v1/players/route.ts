import { requireUser } from '@/server/auth';
import { now, route } from '@/server/http';
import { listOpponents, searchPlayers } from '@/server/social';

export const dynamic = 'force-dynamic';

/** Players to fight, or with ?q= a search by name or Check-in ID. */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  const q = new URL(req.url).searchParams.get('q');
  return q === null ? listOpponents(user, now(req)) : searchPlayers(user, q, now(req));
});
