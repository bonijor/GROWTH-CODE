# Growth Code 4.0 — foundation

Isolated implementation in v4/. The existing root demo remains unchanged.

## Server development

See [server setup and HTTP contract](server/README.md) for the protected
opportunity and approval endpoints on this feature branch. Its third
migration adds private tables and a dedicated database role. The previous
two-migration instructions below cover the original contacts suite only.
The branch workflow runs all three migrations and the HTTP suite.

## Authorization and local verification

Run `node --test v4/core/*.test.mjs` from the repository root with Node 22+.
Local review on 2026-12-26 with Node v24.24.0 passed 34 original tests and
47 tests with the proposed changes. Auth and membership responses are mocks.
See core/SESSION.md and CRM-ARM.md for server and domain boundaries.

## Database draft

Both migrations target a fresh, disposable local Supabase database only.
Use a trusted migration owner that owns the tables. Keep gc_private out of
exposed API schemas. Do not use a production, staging or shared database.

Memberships are provisioned only by privileged code. A permanent Auth user
must have an active membership in the row's tenant. All current RLS policies
depend on the caller's own visible membership. New policies must preserve this.
Test actual tokens for an explicit boolean is_anonymous=false before rollout.
A user with multiple memberships can see authorized rows across those tenants.
Always filter by the selected tenant in server queries.

| Role | Contact reads | Contact inserts and updates |
| --- | --- | --- |
| advisor | Own | Own, no reassignment |
| administrative | Tenant | None |
| supervisor, admin | Tenant | Tenant, active owners on assignment |

Clients cannot delete contacts, move them between tenants, set IDs or
timestamps, or write memberships. The application manage permission is
conceptual. A private trigger checks new assignments under the table owner
and locks the target membership for the transaction. Deactivation preserves
history. Authorized supervisors and admins can reassign existing contacts.

### SQL verification in development

[GitHub Actions run 51958710619](https://github.com/bonijor/GROWTH-CODE/actions/runs/51958710619)
passed on commit `8c13ece` on 2026-12-26 using a fresh local Supabase
stack and PostgreSQL 17.6. Both migrations, the SQL fixture and rollback
check, 47 Node tests and the separate live local Auth/PostgREST tests passed.
[Run 51959038988](https://github.com/bonijor/GROWTH-CODE/actions/runs/51959038988)
also passed on `2f67502`, including both transaction orders and the private
schema check. The workflow runs on pushes to `fix/pr1-v4-tenant-guards`
and `develop/v4-foundation`. Check the run for the exact revision under review.

On a clean local instance, confirm the database and local port before using
the following commands as database administrator. Run from repository root.
Use local credentials via the normal psql prompt or a private password file.

```sh
psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -f v4/supabase/migrations/20261215220300_tenant_contacts.sql \
  -f v4/supabase/migrations/20261226000100_membership_guards.sql \
  -f v4/supabase/tests/tenant_contacts.psql
```

Require exit 0 and the final rollback check. The test uses synthetic users
and simulated JWT claims. It cannot verify token issuance or actual Auth.
The separate CI integration test uses real local Auth, PostgREST and
two PostgreSQL connections. It checks role resolution, revocation, schema
exposure, grants, trigger ownership and both transaction orders. The runner
destroys the local stack after testing. Application routes, browser cookies
and external services remain outside this test. No live rollout.

### Rollback

The fixture rolls back data only. Migrations commit schema changes separately.
Discard the dedicated test database and rebuild from the previous migrations
to restore the prior state. Revert the review patch on its isolated branch.
Do not undo schema changes on a shared database using this procedure.

Reference: https://supabase.com/docs/guides/database/postgres/row-level-security

Brand: navy #0B1733, blue #0066FF, cyan #00C9DF, Montserrat/Inter.

Roadmap: 4.0 Core; 4.1 CRM; 4.2 Connect/contact center; 4.3 ARM; 4.4 Flow; 4.5 Marketing/Analytics; 4.6 Commerce/Web; 5.0 Marketplace. Next: database integration tests, server identity, responsive UI and CRM.
