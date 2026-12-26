# Request identity boundary — 2026-12-15

The session adapter resolves a tenant-scoped actor from a verified Supabase user and active database membership, ignoring client-editable metadata. A tenant identifier is only a selection, never authorization. All failures deny access. The provider is injected so unit tests require no network or credentials.

Integration contract: use only a request-scoped server client authenticated with the user's session, never service-role or a globally shared client. Call resolveActor for each protected request; use its actor with policy.mjs and retain PostgreSQL RLS on the actual operation. Treat denied as access refused and unavailable as service unavailable; do not send provider internals to clients. Anonymous identities are intentionally denied; the Auth provider must return an explicit is_anonymous=false. This adapter does not enforce MFA, perform login or refresh cookies, and is not yet wired to Next.js.

Missing sessions reported as AuthSessionMissingError and 401/403 responses are denied. Unexpected provider failures remain unavailable. Roles come from policy.mjs. Scope every data query to the selected tenant even if the same person belongs to multiple tenants. RLS allows rows for every valid membership under its own role. The client must present the same verified identity for the membership lookup and the actual operation.

Historical test run with node --test v4/core/session.test.mjs. Local Node v22.16.0 on 2026-12-15: 13 tests passed, 0 failed, with synthetic mocked responses. That historical run did not use PostgreSQL or live Supabase Auth. See ../README.md for subsequent local integration results. Next: install and pin Next.js/TypeScript/SSR dependencies, implement per-request cookie client and protected routes, then exercise against disposable PostgreSQL/Supabase. No root demo changes.

References:
- https://supabase.com/docs/reference/javascript/auth-getuser
- https://supabase.com/docs/guides/auth/server-side/creating-a-client
- https://supabase.com/docs/reference/javascript/using-modifiers-maybesingle

For current verification and rollback, see ../README.md.
