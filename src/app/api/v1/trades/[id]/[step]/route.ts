import { requireUser } from '@/server/auth';
import { body, notFound, now, route, uuidParam } from '@/server/http';
import { counterBody } from '@/server/schemas';
import type { TradeStep } from '@/server/trades';
import { TRADE_STEPS, stepOffer } from '@/server/trades';

export const dynamic = 'force-dynamic';

/** accept · decline · counter {chickenId} · accept-counter · reject-counter · cancel */
export const POST = route(async (req, { params }: { params: Promise<{ id: string; step: string }> }) => {
  const { id, step } = await params;
  if (!TRADE_STEPS.includes(step as TradeStep)) throw notFound('step');
  uuidParam(id, 'offer');
  const user = await requireUser(req);
  const chickenId = step === 'counter' ? (await body(req, counterBody)).chickenId : undefined;
  return stepOffer(user, id, step as TradeStep, chickenId, now(req));
});
