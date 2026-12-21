// Players have no accounts: the first visit gets a random token, which the overlay keeps and sends
// as a bearer token. Only its hash is stored.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, schema } from './db';
import { ApiError } from './http';

export type User = typeof schema.users.$inferSelect;

export const newToken = (): string => `pf_${randomBytes(32).toString('base64url')}`;
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

// No 0/O or 1/I: the ID is read out and typed by people.
const ID_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newCheckinId = (): string => `PF-${Array.from({ length: 5 }, () => ID_LETTERS[randomInt(ID_LETTERS.length)]).join('')}`;
export const newDisplayName = (): string => `Nông dân ${randomInt(1000, 10000)}`;

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization');
  const m = h?.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim() || null;
}

/** The player making the request, or 401. */
export async function requireUser(req: Request): Promise<User> {
  const token = bearer(req);
  if (!token) throw new ApiError(401, 'unauthorized', 'no token');
  const [user] = await db().select().from(schema.users).where(eq(schema.users.tokenHash, hashToken(token))).limit(1);
  if (!user) throw new ApiError(401, 'unauthorized', 'unknown token');
  return user;
}

/** The outside check-in system's key (CHECKIN_API_KEY), compared in constant time. */
export function requireCheckinKey(req: Request): void {
  const key = process.env.CHECKIN_API_KEY;
  if (!key) throw new ApiError(503, 'server', 'CHECKIN_API_KEY is not set');
  const given = bearer(req) ?? '';
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(key).digest();
  if (!given || !timingSafeEqual(a, b)) throw new ApiError(401, 'unauthorized', 'wrong check-in key');
}
