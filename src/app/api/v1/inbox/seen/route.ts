import { requireUser } from '@/server/auth';
import { now, route } from '@/server/http';
import { markInboxSeen } from '@/server/social';

export const dynamic = 'force-dynamic';

export const POST = route(async (req) => {
  await markInboxSeen(await requireUser(req), now(req));
});
