# 0010 — Confirmation is customer-owned; requests are immutable

**Status:** Accepted (project owner, 2026-11-29)

**Context:** Unconfirmed Reservations near their deadline could be auto-confirmed to "rescue" them, and customers might want to edit a Request's product, region, or quantity in place instead of submitting a new one.

**Decision:** The system never converts a Reservation into an Allocation on the customer's behalf — the deadline releases, it does not finalize. Requests are immutable after creation except status transitions: product, region, and quantity cannot change; a customer wanting different terms cancels while Reserved and submits a new Request; a Confirmed Request cannot be modified at all in v1.

**Alternatives:** Auto-confirm near Expiry (rejected: commits capacity — and, with the charging extension, charges — to an absent customer). In-place edits of Reserved Requests (rejected: the expansion snapshot and all counters would need re-derivation mid-lifecycle, and edited Requests would blur audit history).

**Consequences:** Confirm is deliberate, customer-initiated, and never fails for capacity or quota reasons — the Reservation is the guarantee. Abandoned flows resolve through Expiry. With the charging extension (ADR 0011), the auto-confirm rejection is stronger still. See [allocation](../domain/allocation.md).
