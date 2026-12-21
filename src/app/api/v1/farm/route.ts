import { requireUser } from '@/server/auth';
import { getFarm } from '@/server/farm';
import { now, route } from '@/server/http';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => getFarm(await requireUser(req), now(req)));
