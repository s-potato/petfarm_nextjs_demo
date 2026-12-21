import { requireUser } from '@/server/auth';
import { now, route } from '@/server/http';
import { listOpponents } from '@/server/social';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => listOpponents(await requireUser(req), now(req)));
