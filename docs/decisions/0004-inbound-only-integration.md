# 0004 — Integration is inbound-only; no outbound webhooks

**Status:** Accepted (project owner, 2026-11-27)

**Context:** The system has downstream consumers — customer automation tools, internal company services, the user panel. Integration could be push (outbound webhooks: subscription registry, transactional outbox, delivery worker with retries and signatures) or pull (external systems call this system's API and poll). The challenge describes consumers as *users of the system* — "the system, in addition to the user panel, will be used by customer automation tools and internal company services" — not as subscribers we notify.

**Decision:** All integration is inbound over the HTTP API. External systems poll for request status, the **Request Event** timeline, and capacity views. There are no webhook subscriptions, no outbound deliveries, no outbox, and no delivery worker. If outbound notification ever becomes a requirement, it arrives as a new decision superseding this ADR.

**Alternatives:** Outbound webhooks — rejected by the project owner as not valid for this project: they add operational surface (delivery worker, endpoint health management, outbound call security) that the challenge does not require, while polling covers the stated consumers.

**Consequences:**
- No WebhookSubscription / WebhookDelivery entities; the only background worker is the expiration worker.
- Explainability for pollers comes from the Request Event timeline exposed via the API.
- The API must make polling efficient for machine consumers: status filters, time-bounded (`since`-style) queries, pagination, and idempotent retries — a design obligation for the API document.
