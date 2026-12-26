// Server-only adapter. Inject a request-scoped, user-session Supabase client, never a service-role client.
import { isRole } from './policy.mjs';
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const denied = () => ({ ok: false, reason: 'denied' });
const unavailable = () => ({ ok: false, reason: 'unavailable' });
export async function resolveActor(client, tenantId) {
  if (!uuid(tenantId)) return denied();
  tenantId = tenantId.toLowerCase();
  try {
    const auth = await client.auth.getUser();
    if (auth.error) {
      const { name, status } = auth.error;
      return name === 'AuthSessionMissingError' || status === 401 || status === 403
        ? denied() : unavailable();
    }
    const user = auth.data?.user;
    if (!uuid(user?.id) || user.is_anonymous !== false) return denied();
    const id = user.id.toLowerCase();
    const result = await client.from('gc_memberships').select('tenant_id,user_id,role,active').eq('tenant_id', tenantId).eq('user_id', id).eq('active', true).maybeSingle();
    if (result.error) return unavailable();
    const m = result.data;
    if (!m || m.tenant_id !== tenantId || m.user_id !== id || m.active !== true || !isRole(m.role)) return denied();
    return { ok: true, actor: Object.freeze({ id, tenantId, role: m.role, active: true }) };
  } catch {
    return unavailable();
  }
}
