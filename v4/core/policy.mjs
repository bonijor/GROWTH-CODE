// Defense in depth only: actor must come from a verified server session.
export const roles = Object.freeze({
  admin: Object.freeze(["read", "write", "manage"]),
  supervisor: Object.freeze(["read", "write"]),
  advisor: Object.freeze(["read", "write"]),
  administrative: Object.freeze(["read"]),
});
export const identifier = value =>
  typeof value === "string" && value.length > 0 && value === value.trim();
export const isRole = value => typeof value === "string" && Object.hasOwn(roles, value);
export function can(actor, action, record) {
  if (!identifier(actor?.id) || !identifier(actor?.tenantId) || !identifier(record?.tenantId) || actor.tenantId !== record.tenantId || actor.active !== true) return false;
  if (!isRole(actor.role)) return false;
  if (actor.role === "advisor" && actor.id !== record.ownerId) return false;
  return roles[actor.role].includes(action);
}
