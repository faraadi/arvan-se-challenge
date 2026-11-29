# 0005 — Millicore CPU and the stored expansion snapshot

**Status:** Accepted (project owner, 2026-11-27; Rejected-scoping refined 2026-11-29)

**Context:** All capacity accounting must use integers (AGENTS.md §9), CPU must remain divisible, and a Request's resource draw must not change when a Product's Resource Bundle is edited later. Two related choices: the CPU Base Unit, and whether a Request stores its expanded per-resource quantities or recomputes them from the live bundle.

**Decision:** CPU is accounted in millicores — 1000 mCPU = 1 vCPU; a 2-vCPU bundle line is stored as `2000`. Every quantity in the system is a non-negative integer in its resource's Base Unit. Each Request stores its expansion snapshot as RequestResource rows, written once when the Request becomes Reserved and never modified. Release, expiry, and reconciliation read these rows instead of recomputing from the current bundle.

**Alternatives:** Fractional or whole-vCPU CPU accounting (rejected: floating point, or no divisibility). Recomputing draws from the live bundle (rejected: later bundle edits would silently change what existing Reservations owe, and counters would not reconcile against stored facts).

**Consequences:** One integer representation everywhere; millicores → vCPU is display-only. RequestResource is the source of truth for what a Reservation or Allocation owes; a Rejected Request gets no rows (ADR 0009). See [resource model](../domain/resource-model.md) and [entities](../domain/entities.md).
