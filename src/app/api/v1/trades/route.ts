import { requireUser } from '@/server/auth';
import { body, now, route } from '@/server/http';
import { offerRequest } from '@/server/schemas';
import { listOffers, makeOffer } from '@/server/trades';

export const dynamic = 'force-dynamic';

export const GET = route(async (req) => listOffers(await requireUser(req), now(req)));

export const POST = route(async (req) => {
  const user = await requireUser(req);
  return makeOffer(user, await body(req, offerRequest), now(req));
});
