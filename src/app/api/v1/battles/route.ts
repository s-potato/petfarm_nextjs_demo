import { requireUser } from '@/server/auth';
import { startFight } from '@/server/battles';
import { body, now, route } from '@/server/http';
import { battleStart } from '@/server/schemas';

export const dynamic = 'force-dynamic';

export const POST = route(async (req) => {
  const user = await requireUser(req);
  return startFight(user, await body(req, battleStart), now(req));
});
