# 0024 — Language choice: TypeScript

**Status:** Accepted (project owner, 2026-12-02 — decided at project start; recorded here for the record)

**Context:** The challenge document lists Go as a plus for the implementation language. The choice of language must serve the evaluation criteria — architecture, implementation quality, reliability, and distributed-systems correctness — under a fixed time budget.

**Decision:** TypeScript with NestJS, owner-confirmed at project start (AGENTS.md §2). Fluency and review speed outrank the Go hint: the correctness core is delivered and reviewed faster in a stack the owner and the reviewing agents know deeply.

**Alternatives:** Go (rejected for this submission: fluent delivery and review outweigh the hint; the hint is not a requirement).

**Consequences:** The correctness core — status-preconditioned guarded transitions, the lease gate, increment-then-verify counters, FCFS ordering, the reconciliation invariants — is deliberately language-agnostic and dated in the domain and design docs, so a future Go rewrite is a translation of documented behavior, not a redesign.
