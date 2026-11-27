# 0003 — Services are not modeled

**Status:** Accepted (project owner, 2026-11-27)

**Context:** The challenge places this system "in the cloud service creation path," and its language repeatedly mentions services being created. A reader might expect a Service aggregate that groups Requests or tracks what was ultimately provisioned.

**Decision:** The system boundary ends at **Requests** and **Allocations**. A Service — the cloud offering a customer ultimately builds — is an external concept: used in documentation for context, never stored, tracked, or referenced by data. The downstream provisioning system consumes a confirmed Request's Allocation when it creates the Service; that consumption is outside this system.

**Alternatives:** A Service aggregate grouping Requests (an order-for-a-service model) — rejected: every required capability is Request-centric, customer automation submits Requests per need, and a Service aggregate would couple this system to provisioning internals that are explicitly out of scope.

**Consequences:** The Request is the sole aggregate root. "Service" is glossary-pinned as external vocabulary and banned as a synonym for Product. Nothing in schema, API, or code carries a service identifier. If correlating Requests that belong to one Service ever becomes a requirement, it arrives as a new decision superseding this ADR.
