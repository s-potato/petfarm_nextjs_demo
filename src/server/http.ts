// Route helpers: JSON answers, the error body of the REST contract, and request validation.
import type { FarmState } from '@petfarm/core';
import type { z } from 'zod';
import { loadDaysOff } from './daysOff';
import { farmForPlayer } from './farms';

/** A refusal or failure answered as `{ error: { code, detail } }` (plus `extra`, e.g. the farm). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

/** A refusal by the game's rules (422), with the farm as it is when there is one. */
export function refused(error: { code: string; detail?: string }, farm?: { rev: number; state: FarmState }): ApiError {
  return new ApiError(422, error.code, error.detail, farm ? { rev: farm.rev, state: farmForPlayer(farm.state) } : undefined);
}

export const notFound = (what: string) => new ApiError(404, 'notFound', what);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id from the path that the database keeps as a uuid: anything else is simply not found. */
export function uuidParam(id: string, what: string): string {
  if (!UUID.test(id)) throw notFound(what);
  return id;
}

type Handler<C> = (req: Request, ctx: C) => Promise<unknown>;

/**
 * Wraps a route: a returned value becomes JSON (a Response passes through); errors become the error body.
 * The days off are loaded first, so the rules are complete.
 */
export function route<C = unknown>(handler: Handler<C>): (req: Request, ctx: C) => Promise<Response> {
  return async (req, ctx) => {
    try {
      await loadDaysOff();
      const out = await handler(req, ctx);
      if (out instanceof Response) return out;
      if (out === undefined) return new Response(null, { status: 204 });
      return Response.json(out);
    } catch (e) {
      if (e instanceof ApiError) {
        const body = { error: e.detail ? { code: e.code, detail: e.detail } : { code: e.code }, ...e.extra };
        return Response.json(body, { status: e.status });
      }
      console.error('[petfarm]', e);
      return Response.json({ error: { code: 'server' } }, { status: 500 });
    }
  };
}

/** The request's JSON body checked against a schema; 400 `invalid` when it doesn't fit. */
export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let data: unknown;
  try {
    const text = await req.text();
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(400, 'invalid', 'the body is not JSON');
  }
  const r = schema.safeParse(data);
  if (!r.success) throw new ApiError(400, 'invalid', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  return r.data;
}

/** The time the server goes by. Tests set it with an `x-debug-now` header (only under NODE_ENV=test). */
export function now(req?: Request): number {
  if (process.env.NODE_ENV === 'test' && req) {
    const h = Number(req.headers.get('x-debug-now'));
    if (Number.isFinite(h) && h > 0) return h;
  }
  return Date.now();
}
