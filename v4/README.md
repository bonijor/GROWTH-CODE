# Growth Code 4.0 — foundation

First isolated implementation increment. The existing root demo remains unchanged.

Run `node --test v4/core/policy.test.mjs` from repository root using Node 22 or newer.

The pure policy module is not authentication, a server authorization boundary, nor database RLS. It must only receive verified identity and tenant membership from a future server. Do not use real customer data. Next: server identity, membership schema, database policies with cross-tenant integration tests, accessible responsive interface, CRM and ARM.

Brand: navy #0B1733, blue #0066FF, cyan #00C9DF, Montserrat/Inter.

Roadmap: 4.0 Core; 4.1 CRM; 4.2 Connect/contact center; 4.3 ARM; 4.4 Flow; 4.5 Marketing/Analytics; 4.6 Commerce/Web; 5.0 Marketplace. All remain planned except the initial policy module.
