# 0001 — Bundle-based products with resource-level capacity

**Status:** Accepted (project owner, 2026-11-27)

**Context:** The challenge states that products consume resources (CPU, RAM, storage, GPU, IP addresses, managed-service capacity), that a service typically needs several resources at once, and that resource natures differ — some divisible, some discrete, with per-product sales limits. Two catalog models were possible: products as single-resource capacity lines, or products as fixed resource bundles.

**Decision:** A Product is a catalog entry ordered in units; each unit consumes a fixed **Resource Bundle** (for example, VM-S = 2 vCPU + 4 GiB RAM + 50 GiB storage + 1 public IP). Because multiple products draw on the same pools, **Capacity and Availability are accounted per (Resource, Region)**, not per product. Divisible vs discrete behavior is expressed as Sales Policy increments on the product quantity, not as a separate data shape. Quotas remain per product, in product units.

**Alternatives:**
1. Resource-line products — each product offers a single resource, requests compose multiple lines. Rejected by the project owner in favor of plan-shaped products.
2. Per-product capacity pools — rejected as incoherent once products share the same resource pools.

**Consequences:** Multi-resource atomicity is enforced inside the bundle: reserving N units of a product must atomically reserve N × each resource quantity in its bundle, or nothing. Request validation expands the bundle into per-resource quantities at submit time. New products can be added without restructuring capacity pools.
