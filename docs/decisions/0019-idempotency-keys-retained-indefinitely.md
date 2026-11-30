# 0019 — Idempotency keys are retained indefinitely

**Status:** Accepted (project owner, 2026-11-30)

**Context:** Same-key replays must always return the original outcome (invariant 10). The open question was whether keys are retained forever or cleaned up after a TTL on terminal requests.

**Decision:** Idempotency keys are retained indefinitely. The unique (customer, Idempotency Key) index is permanent: "previous requests" remains a complete decision log ([ADR 0009](0009-persisted-rejection-outcomes.md)), replays work at any time, and no cleanup machinery exists in v1.

**Alternatives:** TTL-based cleanup of keys on terminal requests (rejected: a second sweep responsibility that races late replays, solving a size problem that does not exist at challenge scale); key reuse after a retention window (rejected: murkier replay semantics for no gain).

**Consequences:** No cleanup code. The requests table grows monotonically; at real scale the answer is time-partitioning — recorded in the scaling discussion. See [api](../design/api.md).
