// Pure authorization policy for the prototype; server identity must be verified before use.
export const roles = Object.freeze({admin:["read","write","manage"],supervisor:["read","write"],advisor:["read","writeOwn"],administrative:["read"]});
export function can(actor, action, record) {
  if (!actor?.tenantId || !record?.tenantId || actor.tenantId !== record.tenantId || actor.active !== true) return false;
  if (!Object.hasOwn(roles,actor.role)) return false;
  if (actor.role === "advisor" && (!actor.id || actor.id !== record.ownerId)) return false;
  return roles[actor.role].includes(action) || (action === "write" && roles[actor.role].includes("writeOwn"));
}
