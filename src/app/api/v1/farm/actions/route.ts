import { requireUser } from '@/server/auth';
import { runAction } from '@/server/farm';
import { body, now, route } from '@/server/http';
import { actionBody } from '@/server/schemas';

export const dynamic = 'force-dynamic';

export const POST = route(async (req) => {
  const user = await requireUser(req);
  const { action } = await body(req, actionBody);
  return runAction(user, action, now(req));
});
