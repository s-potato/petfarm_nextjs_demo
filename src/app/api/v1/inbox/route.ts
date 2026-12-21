import { requireUser } from '@/server/auth';
import { now, route } from '@/server/http';
import { inbox } from '@/server/social';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => inbox(await requireUser(req), now(req)));
