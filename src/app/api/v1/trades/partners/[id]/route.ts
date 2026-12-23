import { requireUser } from '@/server/auth';
import { now, route, uuidParam } from '@/server/http';
import { partnerOf } from '@/server/trades';

export const dynamic = 'force-dynamic';

/** One player to invite, with the chickens they could trade. */
export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(req);
  const { id } = await params;
  return partnerOf(user, uuidParam(id, 'player'), now(req));
});
