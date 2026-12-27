// The shapes requests may have. @petfarm/core checks what they mean (is the chicken yours, alive…);
// these only keep malformed data out of it.
import type { BattleAction, FarmAction, OfferRequest } from '@petfarm/core';
import { z } from 'zod';

const id = z.string().min(1).max(64);
const move = z.string().min(1).max(48);

/** Farm actions a player may send to POST /api/v1/farm/actions (fights have their own routes). */
export const farmAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tapEgg') }),
  z.object({ type: z.literal('checkin') }),
  z.object({ type: z.literal('care'), kind: z.enum(['feed', 'play']) }),
  z.object({ type: z.literal('pet') }),
  z.object({ type: z.literal('newEgg') }),
  z.object({ type: z.literal('promote'), chickenId: id }),
  z.object({ type: z.literal('toStorage'), chickenId: id }),
  z.object({ type: z.literal('toGarden'), chickenId: id, swapWith: id.optional() }),
  z.object({ type: z.literal('setLead'), chickenId: id }),
  z.object({ type: z.literal('reorder'), order: z.array(id).max(20) }),
  z.object({ type: z.literal('setTeam'), team: z.array(id).max(20) }),
  z.object({ type: z.literal('collectFeathers') }),
  z.object({ type: z.literal('train'), chickenId: id, stat: z.enum(['hp', 'atk', 'def', 'spa', 'spd', 'spe']), points: z.number().int().min(1).max(1000) }),
  z.object({ type: z.literal('rename'), chickenId: id, nickname: z.string().max(80).nullable() }),
  z.object({ type: z.literal('setMoves'), chickenId: id, moves: z.array(move).max(8) }),
  z.object({ type: z.literal('learnMove'), chickenId: id, move, replace: move.nullable() }),
  z.object({ type: z.literal('setLocale'), locale: z.enum(['vi', 'en']).nullable() }),
]) satisfies z.ZodType<FarmAction>;

/** Fight actions, which the overlay sends to the fight routes instead. */
export const FIGHT_ACTIONS = new Set(['battleStart', 'battleAct', 'battleForfeit', 'battleClose']);

export const actionBody = z.object({ action: z.object({ type: z.string() }).passthrough() });

export const sessionCreate = z.object({ timezone: z.string().max(64).optional() });

export const sessionPatch = z.object({
  displayName: z.string().trim().min(1).max(32).optional(),
  newCheckinId: z.literal(true).optional(),
});

export const checkinBody = z.object({ checkinId: z.string().trim().min(1).max(32) });

export const offerRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open'), chickenId: id, requestedSpeciesId: z.string().max(40).nullable() }),
  z.object({ kind: z.literal('direct'), chickenId: id, targetId: z.uuid(), requestedChickenId: id }),
]) satisfies z.ZodType<OfferRequest>;

export const counterBody = z.object({ chickenId: id });

export const battleStart = z.object({
  mode: z.enum(['real', 'practice']),
  opponent: z.enum(['bot', 'player']),
  opponentId: z.uuid().optional(),
  aiLevel: z.enum(['easy', 'normal']).optional(),
});

export const battleAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), move }),
  z.object({ type: z.literal('switch'), index: z.number().int().min(0).max(10) }),
  z.object({ type: z.literal('continue') }),
  // The answer to a move learned in the middle of a fight (rules that give EXP per beaten foe).
  z.object({ type: z.literal('learn'), replace: move.nullable() }),
]) satisfies z.ZodType<BattleAction>;

// Doesn't compile when core has a fight action that is missing above.
type Missing = Exclude<BattleAction['type'], z.infer<typeof battleAction>['type']>;
true satisfies [Missing] extends [never] ? true : Missing;

/** `step`: how many turns the page had seen (`history.length`). Without it nothing is checked. */
export const turnBody = z.object({ action: battleAction, step: z.number().int().min(0).optional() });
