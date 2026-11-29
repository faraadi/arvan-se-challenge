# Capacity Allocation — Domain Glossary

Canonical vocabulary for the capacity allocation system. These terms are used consistently across domain docs, design docs, code, database schema, and API. Aliases listed under _Avoid_ must not be introduced in new material.

## Catalog & capacity

**Resource**:
A raw cloud resource category — CPU, RAM, storage, GPU, IP address, or managed-service capacity — measured in its **Base Unit**. Capacity is tracked per Resource and Region.
_Avoid_: resource type, resource kind, commodity

**Base Unit**:
The measurement unit a **Resource** is accounted in: one millicore (CPU), one MiB (RAM), one GiB (storage), or one counted unit (GPU, IP address, managed-service slot).

**Region**:
A geographic location where capacity is offered. **Reservations** and **Allocations** draw on capacity per **Resource** and Region.
_Avoid_: zone, datacenter, location

**Product**:
A sellable catalog entry ordered in units; each unit consumes a fixed **Resource Bundle**. Governed by its **Sales Policy** and offered in one or more **Regions**.
_Avoid_: SKU, plan, service

**Resource Bundle**:
The fixed set of **Resource** quantities that one unit of a **Product** consumes — for example 2 vCPU, 4 GiB RAM, 50 GiB storage, one public IP.
_Avoid_: spec, composition, recipe

**Sales Policy**:
A Product's offering rules: minimum quantity increment and maximum quantity per **Request** (`maxPerRequest`).
_Avoid_: limit, restriction

**Discrete Product**:
A Product ordered as a whole count of complete **Resource Bundles** — for example a virtual-machine size or a public IP.
_Avoid_: unit product, indivisible product

**Divisible Product**:
A Product whose quantity can be any multiple of its **Sales Policy** increment — for example block storage ordered by GiB.
_Avoid_: fractional product

**Capacity**:
The total quantity of a **Resource** offered in a Region.
_Avoid_: stock, inventory

**Availability**:
The quantity of a **Resource** a new **Request** can draw on: **Capacity** minus **Allocations** and active **Reservations**. Availability shown to customers is advisory; the authoritative check happens when a Request is submitted.
_Avoid_: free capacity, remaining capacity

## Customers & limits

**Customer**:
An organization that submits **Requests** under a contract.
_Avoid_: user, tenant, account, client

**Quota**:
The Customer's contract terms for a **Product**, across all Regions: a usage ceiling measured in Product units (**Reservations** and **Allocations** both count), and an optional cap on **Active Requests** (`maxPerCustomer`).
_Avoid_: limit, cap, allowance

## Requests & lifecycle

**Request**:
A Customer's bid for a quantity of a single **Product** in one Region, tracked through its lifecycle. All **Resources** in the Product's **Resource Bundle** are reserved atomically with it.
_Avoid_: order, ticket, booking, request item, line item

**Active Request**:
A Request in the Confirmed or Reserved status — in use, or with capacity reserved pending a decision. Counts toward the contract's `maxPerCustomer` cap; Cancelled, Expired, and Rejected never count.
_Avoid_: open request, pending request

**Reservation**:
Capacity temporarily set aside for a Request pending confirmation. A Reservation consumes **Availability** and **Quota** until it is confirmed, cancelled, or expires. Its status form is _Reserved_.
_Avoid_: hold, lease, lock

**Allocation**:
Capacity firmly assigned to a Customer when a Request is confirmed.
_Avoid_: commitment, purchase

**Expiry**:
The deadline after which an unconfirmed Reservation is released automatically.
_Avoid_: timeout, lease end

**Confirm**:
The customer action that converts a Reservation into an Allocation.

**Cancel**:
The customer action that releases a Reservation without creating an Allocation.

**Release**:
Returning reserved capacity to **Availability**, via **Cancel** or **Expiry**.

## Audit & idempotency

**Request Event**:
An immutable record of one Request lifecycle transition, kept for tracking and for explaining state after failures.
_Avoid_: log entry, audit row

**Idempotency Key**:
A customer-supplied identifier that makes a retried Request return the original outcome instead of creating a second logical Request.
_Avoid_: dedup key, request token

**Reconciliation**:
The verification of maintained counters (capacity and quota usage) against the facts in **Request** and RequestResource records; it detects and repairs drift so maintained state stays explainable.
_Avoid_: drift check, recompute

## System boundary

**Service**:
The cloud offering a **Customer** ultimately builds on the provider's platform — for example a virtual machine or a managed cluster. External to this system: we handle the capacity leg of its creation path and never store or track Services (see [ADR 0003](../decisions/0003-services-are-not-modeled.md)).
_Avoid_: using "service" as a synonym for **Product**
