import { requireUser } from '@/server/auth';
import { now, route } from '@/server/http';
import { listPartners } from '@/server/trades';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => listPartners(await requireUser(req), now(req)));
