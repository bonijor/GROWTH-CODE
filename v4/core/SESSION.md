# Request identity boundary — 2026-12-15

The session adapter resolves a tenant-scoped actor from a verified Supabase user and active database membership, ignoring client-editable metadata. A tenant identifier is only a selection, never authorization. All failures deny access. The provider is injected so unit tests require no network or credentials.

Integration contract: use only a request-scoped server client authenticated with the user's session, never service-role or a globally shared client. Call resolveActor for each protected request; use its actor with policy.mjs and retain PostgreSQL RLS on the actual operation. Treat denied as access refused and unavailable as service unavailable; do not send provider internals to clients. Anonymous identities are intentionally denied; the Auth provider must return an explicit is_anonymous=false. This adapter does not enforce MFA, perform login or refresh cookies, and is not yet wired to Next.js.

Tests: node --test v4/core/session.test.mjs. Local Node v22.16.0 on 2026-12-15: 13 tests passed, 0 failed, with synthetic mocked responses. PostgreSQL and live Supabase Auth not tested. Next: install and pin Next.js/TypeScript/SSR dependencies, implement per-request cookie client and protected routes, then exercise against disposable PostgreSQL/Supabase. No root demo changes.

References:
- https://supabase.com/docs/reference/javascript/auth-getuser
- https://supabase.com/docs/guides/auth/server-side/creating-a-client
- https://supabase.com/docs/reference/javascript/using-modifiers-maybesingle

Rollback: revert this isolated commit.
