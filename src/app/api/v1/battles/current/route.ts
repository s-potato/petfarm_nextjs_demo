import { requireUser } from '@/server/auth';
import { currentFight } from '@/server/battles';
import { now, route } from '@/server/http';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => ({ battle: await currentFight(await requireUser(req), now(req)) }));
