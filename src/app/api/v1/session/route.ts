import { requireUser } from '@/server/auth';
import { body, now, route } from '@/server/http';
import { sessionCreate, sessionPatch } from '@/server/schemas';
import { createSession, sessionOf, updateSession } from '@/server/session';

export const dynamic = 'force-dynamic';

/** A new player (no token needed): answers with the token to keep. */
export const POST = route(async (req) => {
  const { timezone } = await body(req, sessionCreate);
  return Response.json(await createSession(timezone, now(req)), { status: 201 });
});

export const GET = route(async (req) => sessionOf(await requireUser(req), now(req)));

export const PATCH = route(async (req) => {
  const user = await requireUser(req);
  return updateSession(user, await body(req, sessionPatch), now(req));
});
