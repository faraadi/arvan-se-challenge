# 0002 — Requests are single-product

**Status:** Accepted (project owner, 2026-11-27)

**Context:** With bundle-based products (ADR 0001), one request already spans multiple resources atomically through its product's Resource Bundle. The open question was whether a Request may also compose several different products for one service (for example, VMs + extra block storage + extra public IPs).

**Decision:** A Request is for exactly one Product and a quantity of it, in one Region. All Resources in the product's Resource Bundle are reserved atomically with it. A customer composing a multi-product service issues several independent Requests.

**Alternatives:** Multi-item requests — one request carrying 1..N (product, quantity) lines reserved all-or-nothing. Rejected by the project owner: the simpler API and lifecycle outweigh cross-product atomicity, and multi-product composition is an upstream concern (customer panel or orchestrator), not this system's.

**Consequences:**
- A customer whose **Service** requires several **Products** issues independent Requests; they can succeed or fail separately, leaving that Service's capacity partially reserved. Accepted, and mitigated by clear per-request outcomes and reasons.
- The multi-resource atomicity requirement (AGENTS.md §7.4) is satisfied at the bundle level.
- There is no Request Item entity or table; the request shape is (product, region, quantity).
