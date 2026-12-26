# CRM and ARM foundation

The core contains pure functions. The [HTTP server](server/README.md) persists changes and reviews. Use a freshly resolved actor, a record read by tenant and
ID under the same user session, and server-controlled agent configuration.
Never trust client-supplied role, tenant membership, record ownership or mode.
Record IDs must be nonempty strings without leading or trailing whitespace.

- CRM returns a new deal and an event. A loss needs a reason. Closed deals
  stay closed. Open stages may be skipped or revisited. No ordered workflow
  is assumed. Before persistence, check the expected previous stage and
  commit the event with the deal update in one transaction.
- ARM permits configured reads. Sending, editing or changing budgets can
  only be denied or returned for review, including in auto mode. A review
  request never authorizes execution. Requests and decisions are stored. There is no executor.
  Before integrating one, require action-specific authority, recheck access,
  and bind a single-use, expiring approval to tenant, actor, agent, record,
  action and exact parameters. Persist decisions and outcomes.

Run `node --test v4/core/*.test.mjs`. The isolated CI workflow tests the HTTP API. UI integration remains pending.
