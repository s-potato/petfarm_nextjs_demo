import { requireUser } from '@/server/auth';
import { ApiError, now, route } from '@/server/http';
import { rankings } from '@/server/social';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => {
  const by = new URL(req.url).searchParams.get('by') ?? 'level';
  if (by !== 'level' && by !== 'battle') throw new ApiError(400, 'invalid', 'by');
  return rankings(await requireUser(req), by, now(req));
});
