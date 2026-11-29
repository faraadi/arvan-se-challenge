# 0011 — Charging extension: wallet ledger in the same datastore

**Status:** Accepted (project owner, 2026-11-29) — records a designed extension; payment and billing stay out of v1 scope

**Context:** Payment and billing are out of scope for v1 (AGENTS.md §4.3), but the challenge rewards showing how the design evolves. In production, Confirming would deduct credit, and finance needs guarantees against over- and under-charging. A wallet call placed inside the confirm handler — the "last task in the workflow" — creates a cross-system failure window where money is lost or duplicated.

**Decision:** When charging arrives, the credit/wallet ledger lives in the same PostgreSQL database as the rest of the system, chosen over a separate wallet service so the whole confirmation — status change, counter shift, money — stays inside the single transaction that already exists. Money mirrors the capacity lifecycle: Authorize funds at submit (a funds gate joins the submit gates; compensation = Void), Capture at Confirm (the pivot; "Confirmed ⟺ captured"), Void at Cancel/Expiry (rides the release guard, at most once, a no-op if never authorized). Guarantees: no over-charge (capture is idempotent per Request), no under-charge (capture commits with the Confirmed status), no funds lost on abandonment (Expiry voids the authorization).

**Alternatives:** A separate wallet service — a true cross-system saga with pending-capture state, retries, and reconciliation (rejected for this task: out of scope, and the first crack in "one transaction is the whole truth"; would arrive as a new decision superseding this ADR).

**Consequences:** The lifecycle, invariants, and failure behavior extend to money unchanged. Auto-confirm would mean charging an absent customer, reinforcing ADR 0010. Wallet, Authorize, Capture, and Void are extension-scoped terms defined in [allocation](../domain/allocation.md), not v1 glossary terms.
