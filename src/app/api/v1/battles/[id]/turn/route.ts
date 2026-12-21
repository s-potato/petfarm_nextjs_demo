import { requireUser } from '@/server/auth';
import { playFight } from '@/server/battles';
import { body, now, route } from '@/server/http';
import { turnBody } from '@/server/schemas';

export const dynamic = 'force-dynamic';

export const POST = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const user = await requireUser(req);
  const { action } = await body(req, turnBody);
  return playFight(user, id, { type: 'battleAct', action }, now(req));
});
