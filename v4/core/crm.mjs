import { can, identifier } from './policy.mjs';

export const stages = Object.freeze(['new', 'contacted', 'qualified', 'quoted', 'negotiation', 'won', 'lost']);

export function transition(actor, deal, next, reason = '') {
  if (!can(actor, 'write', deal)) return { ok: false, reason: 'denied' };
  if (!identifier(deal.id)) return { ok: false, reason: 'invalid_deal' };
  if (!stages.includes(deal.stage) || !stages.includes(next) || deal.stage === next) {
    return { ok: false, reason: 'invalid_stage' };
  }
  if (['won', 'lost'].includes(deal.stage)) return { ok: false, reason: 'closed' };
  if (next === 'lost' && (typeof reason !== 'string' || !reason.trim())) {
    return { ok: false, reason: 'reason_required' };
  }
  return {
    ok: true,
    deal: { ...deal, stage: next },
    event: {
      tenantId: deal.tenantId, actorId: actor.id, dealId: deal.id,
      from: deal.stage, to: next, reason: next === 'lost' ? reason.trim() : null
    }
  };
}
