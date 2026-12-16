# Growth Code 4.0 — foundation

Isolated implementation in v4/. The existing root demo remains unchanged.

## Authorization
Run `node --test v4/core/policy.test.mjs` from repository root using Node 22 or newer.
Local Node 22.16.0 run on 2026-12-15: 12 tests passed, zero failed. This pure policy is defense in depth only; verified server identity is required.

## Database draft
The migration in v4/supabase/migrations targets a fresh local Supabase PostgreSQL database. It creates tenants, memberships and contacts with explicit RLS policies, restricted grants and a same-tenant owner foreign key. Membership provisioning is privileged-only. Clients cannot delete contacts or change their tenant. Advisors can access their own contacts, administrative users read within tenant, supervisors/admins read and write within tenant. An admin can assign a contact to an inactive membership in this draft; active-owner validation and historical ownership rules remain undecided. The app-level 'manage' permission is conceptual; no client membership management is exposed.

SQL tests are a rollback-only synthetic fixture: after applying migration to a disposable local Supabase database, execute `psql "$LOCAL_DATABASE_URL" -v ON_ERROR_STOP=1 -f v4/supabase/tests/tenant_contacts.psql` as database administrator. Never run on production. PostgreSQL/Supabase not available in the current test environment; migration and SQL tests NOT executed. No auth server, live integration or production deployment. Before use, add positive insert/update tests for all roles, verified session integration, audit trail, safe provisioning, and validate on actual local PostgreSQL.

Reference: https://supabase.com/docs/guides/database/postgres/row-level-security

Brand: navy #0B1733, blue #0066FF, cyan #00C9DF, Montserrat/Inter.

Roadmap: 4.0 Core; 4.1 CRM; 4.2 Connect/contact center; 4.3 ARM; 4.4 Flow; 4.5 Marketing/Analytics; 4.6 Commerce/Web; 5.0 Marketplace. Next: database integration tests, server identity, responsive UI and CRM.
