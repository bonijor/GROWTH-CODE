import { can, identifier } from './policy.mjs';

const reads = new Set(['summarize', 'recommend', 'classify']);
const writes = new Set(['send_message', 'update_record', 'change_budget']);

export function evaluateAgentAction(actor, agent, record, action) {
  if (!can(actor, 'read', record) || !identifier(record.id)) return 'denied';
  if (agent?.tenantId !== actor.tenantId || agent.active !== true) return 'denied';
  if (!Array.isArray(agent.actions) || !agent.actions.includes(action)) return 'denied';
  if (!['read', 'approval', 'auto'].includes(agent.mode)) return 'denied';
  if (reads.has(action)) return 'allowed';
  if (!writes.has(action) || agent.mode === 'read' || !can(actor, 'write', record)) return 'denied';
  // A request for review is never permission to execute.
  return 'approval_required';
}
