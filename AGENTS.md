# Growth Code engineering instructions

Growth Code is a public demo evolving into a multi-tenant SaaS. Current index.html is a localStorage prototype, not production-ready. Preserve demo behavior and branding (#0B1733, #0066FF, #00C9DF; Montserrat/Inter). Prioritize authentication, server-enforced authorization, tenant isolation and auditability. Use synthetic data only. No secrets in Git. Work via isolated branches and draft PRs; human approval before merge or production deployment. Document decisions, tests actually run, limitations and rollback. Prefer a modular monolith and incremental migration. Never claim simulated integrations are live.

Specialists are defined in .github/agents/. Availability depends on GitHub Copilot entitlement.
