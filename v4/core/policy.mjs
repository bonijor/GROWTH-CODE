// Defense in depth only: actor must come from a verified server session.
export const roles = Object.freeze({
  admin: Object.freeze(["read", "write", "manage"]),
  supervisor: Object.freeze(["read", "write"]),
  advisor: Object.freeze(["read", "write"]),
  administrative: Object.freeze(["read"]),
});
const identifier = value => typeof value === "string" && value.trim().length > 0;
export function can(actor, action, record) {
  if (!identifier(actor?.id) || !identifier(actor?.tenantId) || !identifier(record?.tenantId) || actor.tenantId !== record.tenantId || actor.active !== true) return false;
  if (typeof actor.role !== "string" || !Object.hasOwn(roles, actor.role)) return false;
  if (actor.role === "advisor" && actor.id !== record.ownerId) return false;
  return roles[actor.role].includes(action);
}
