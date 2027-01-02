# Protected CRM and ARM HTTP API

This branch adds a Node HTTP server, separate from the public demo. There
is no external action executor. Use only an isolated local Supabase project
with synthetic records. The integration workflow provisions its own stack,
starts an ephemeral HTTP listener and removes the stack when done.

## Local setup

1. Use Node 24. Apply the three SQL migrations in filename order as the
   local migration owner.
2. Provision a dedicated LOGIN with NOINHERIT, NOSUPERUSER, NOBYPASSRLS,
   no object ownership and permission to SET ROLE gc_api. Keep credentials
   outside Git. The HTTP server starts each transaction as gc_api.
3. Set SUPABASE_URL, SUPABASE_ANON_KEY and GC_DATABASE_URL to that local
   stack and restricted database login. Use the public anon key. Never
   use the service role. From v4/server run npm install --ignore-scripts,
   then npm start. Default listener is 127.0.0.1 port 3000.
4. Seed active memberships and the tenant's gc_private.agents via a trusted
   administrator. Agent actions, mode and active state come from the database.
   Browser sign-in, cookies and provisioning are outside this API.

## Contract

Prefix every route with `/v4/tenants/{tenantId}/deals`. IDs are lowercase
UUIDs. Send a Supabase access token as Authorization Bearer and POST bodies
as application/json, at most 16 KiB. Each request verifies Auth, resolves the
membership and rechecks the locked role inside the write or read transaction.

| Method | Suffix | Input or result |
| --- | --- | --- |
| GET | collection | Latest 100 visible opportunities |
| POST | collection | `{"title":"Synthetic deal"}` creates a new deal owned by the caller and event 1 |
| GET | /{id} | Current opportunity and version |
| GET | /{id}/events | Ordered stage history |
| POST | /{id}/stage | `{"version":1,"stage":"lost","reason":"Declined"}` |
| POST | /{id}/approvals | agentId, version, action and validated action-specific parameters |
| GET | /{id}/approvals | Own requests, or all for tenant admins, with status and reviewer |
| POST | /{id}/approvals/{requestId}/decision | `{"decision":"approved"}` or `{"decision":"rejected"}` |

Advisors access their own deals. Supervisors and admins can edit tenant deals.
Administrative members can read deals and stage events only. Stage changes lock
the deal and compare its version before writing an event in the same transaction.
A 409 requires refreshing the record. Missing or invisible records return 404.

Only another admin of the tenant may decide once, within 24 hours, for
the exact stored deal version, agent, action and parameters. Approvals recheck
the original member and current agent permissions. A decision records a
review only. No send, budget change, external integration or execution token
is issued. Do not submit credentials or real customer data in parameters.
### Provisional ARM review payloads

Each action accepts exactly these fields. Unknown fields, invalid values or
unrecognized actions cannot be approved (422 for an invalid payload after
authorization; malformed request envelopes return 400).

| Action | Parameters |
| --- | --- |
| send_message | `{"text":"Synthetic message"}` (1–2000 UTF-16 units, nonblank) |
| update_record | `{"title":"Synthetic opportunity"}` (1–160 UTF-16 units, nonblank) |
| change_budget | `{"campaignId":"synthetic_01","amountMinor":12500,"currency":"ARS"}` (positive safe integer minor units; ARS or USD; 1–100 ASCII campaign identifier characters) |

These schemas are deliberately provisional and review-only: external
destination and tenant-scoped campaign ownership are not yet resolved.
Do not use these requests to execute actions. Existing out-of-contract
requests cannot be approved under the new rules; an authorized reviewer
may reject them. Payload text is not sanitized for eventual rendering and
must be rendered as text, never as HTML. Execution controls and integration
ownership checks remain pending.

## Tests and rollback

Run node --test v4/core/*.test.mjs from the repository root. The branch workflow
also exercises real Auth, PostgreSQL, PostgREST, concurrency and server routes.
The test runner uses an administrative connection to seed fixtures, provisions
a separate temporary login with permission to assume gc_api and sets that
restricted role for route transactions. The real runtime login must be
provisioned separately. Discard the disposable stack to undo local schema
changes. The branch has no effect on the running demo.
