import { requireUser } from '@/server/auth';
import { now, route, uuidParam } from '@/server/http';
import { visitGarden } from '@/server/social';

export const dynamic = 'force-dynamic';

export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  await requireUser(req);
  const { id } = await params;
  return visitGarden(uuidParam(id, 'player'), now(req));
});
