import { requireUser } from '@/server/auth';
import { playFight } from '@/server/battles';
import { now, route } from '@/server/http';

export const dynamic = 'force-dynamic';

export const POST = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  return playFight(await requireUser(req), id, { type: 'battleForfeit' }, now(req));
});
