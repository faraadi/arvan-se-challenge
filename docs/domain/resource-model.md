# Resource Model

How raw cloud resources are categorized, measured, and accounted. Follows the [glossary](glossary.md), [entities](entities.md), and [ADR 0001](../decisions/0001-bundle-based-products-resource-level-capacity.md) (capacity accounted per Resource and Region).

## Resource categories and Base Units

| Resource | Code | Base Unit | Notes |
|---|---|---|---|
| CPU | `cpu` | millicore (mCPU) | 1000 mCPU = 1 vCPU |
| RAM | `ram` | MiB | byte-based integer unit |
| Storage | `storage` | GiB | products define increments (for example, minimum 1 GiB) |
| GPU | `gpu` | count | discrete accelerator units |
| IP address | `ip` | count | public addresses |
| Managed-service capacity | `managed` | service unit (count) | managed-offering slots |

The categories are seeded reference data, not a hard-coded enum: a new resource joins as data with its Base Unit, and products can immediately reference it in their bundles.

CPU is accounted in millicores ([ADR 0005](../decisions/0005-millicore-cpu-and-stored-expansion-snapshot.md)): a 2-vCPU bundle line is stored as `2000` — mCPU, 1000 per vCPU, familiar from Kubernetes — so CPU stays divisible while all accounting stays integer.

## Integer accounting rule

Every quantity in the system — bundle lines, capacity totals, reserved/allocated counters, expansion snapshots — is a non-negative integer in the resource's Base Unit. No floating-point arithmetic anywhere in capacity accounting (AGENTS.md §9).

The only conversion rule in the system is display-only: millicores ÷ 1000 for human-facing vCPU labels. API payloads carry base units only — a single representation, no dual-source confusion.

## Divisibility

Divisibility is a product concern, not a Resource attribute (ADR 0001). A **Divisible Product** sets a small Sales Policy increment in base units (block storage ordered by GiB); a **Discrete Product** sells only whole bundle units (VM sizes, IP addresses). The Resource stays minimal: code, name, base unit.

## Scarcity

Scarce products are data, not code: a pool with a small `total` in a given (Resource, Region) behaves identically to an abundant one — the reservation guard is the same in both cases. Seed data will deliberately include one scarce pool so exhausted-capacity behavior is demonstrable end to end.

## Capacity pools

Each (Resource, Region) pair carries one **Capacity** row: `total` plus maintained `reserved`/`allocated` counters (see [entities](entities.md)). Totals are adjusted by internal operations (directly in v1 — there is no customer API for this), and every Product offered in a Region requires capacity pools to exist for all resources in its bundle.
