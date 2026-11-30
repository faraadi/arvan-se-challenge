-- CreateEnum
CREATE TYPE "request_status" AS ENUM ('reserved', 'confirmed', 'cancelled', 'expired', 'rejected');

-- CreateEnum
CREATE TYPE "request_actor" AS ENUM ('customer', 'system');

-- CreateTable
CREATE TABLE "regions" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resources" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "base_unit" TEXT NOT NULL,

    CONSTRAINT "resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "increment" BIGINT NOT NULL,
    "max_per_request" BIGINT NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_resources" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "quantity_per_unit" BIGINT NOT NULL,

    CONSTRAINT "product_resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_offerings" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "region_id" UUID NOT NULL,

    CONSTRAINT "product_offerings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity" (
    "id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "region_id" UUID NOT NULL,
    "total" BIGINT NOT NULL,
    "reserved" BIGINT NOT NULL DEFAULT 0,
    "allocated" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "capacity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "api_key_hash" TEXT NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotas" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "ceiling" BIGINT NOT NULL,
    "max_per_customer" INTEGER,
    "reserved" BIGINT NOT NULL DEFAULT 0,
    "allocated" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "quotas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "requests" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "region_id" UUID NOT NULL,
    "quantity" BIGINT NOT NULL,
    "status" "request_status" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "reason_code" TEXT,
    "expiry" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "request_resources" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "quantity" BIGINT NOT NULL,

    CONSTRAINT "request_resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "request_events" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "from_status" "request_status",
    "to_status" "request_status" NOT NULL,
    "actor" "request_actor" NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "request_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_lock" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "locked_until" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "worker_lock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "regions_code_key" ON "regions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "resources_code_key" ON "resources"("code");

-- CreateIndex
CREATE UNIQUE INDEX "products_sku_key" ON "products"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "product_resources_product_id_resource_id_key" ON "product_resources"("product_id", "resource_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_offerings_product_id_region_id_key" ON "product_offerings"("product_id", "region_id");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_resource_id_region_id_key" ON "capacity"("resource_id", "region_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_api_key_hash_key" ON "customers"("api_key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "quotas_customer_id_product_id_key" ON "quotas"("customer_id", "product_id");

-- CreateIndex
CREATE INDEX "requests_customer_id_product_id_status_idx" ON "requests"("customer_id", "product_id", "status");

-- CreateIndex
CREATE INDEX "requests_customer_id_created_at_idx" ON "requests"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "requests_customer_id_idempotency_key_key" ON "requests"("customer_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "request_resources_request_id_resource_id_key" ON "request_resources"("request_id", "resource_id");

-- CreateIndex
CREATE INDEX "request_events_request_id_occurred_at_idx" ON "request_events"("request_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "worker_lock_name_key" ON "worker_lock"("name");

-- AddForeignKey
ALTER TABLE "product_resources" ADD CONSTRAINT "product_resources_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_resources" ADD CONSTRAINT "product_resources_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_offerings" ADD CONSTRAINT "product_offerings_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_offerings" ADD CONSTRAINT "product_offerings_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity" ADD CONSTRAINT "capacity_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity" ADD CONSTRAINT "capacity_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requests" ADD CONSTRAINT "requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requests" ADD CONSTRAINT "requests_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "requests" ADD CONSTRAINT "requests_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request_resources" ADD CONSTRAINT "request_resources_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request_resources" ADD CONSTRAINT "request_resources_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request_events" ADD CONSTRAINT "request_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written SQL (Prisma cannot express CHECK constraints or partial indexes).
-- Invariants: docs/domain (capacity, quotas), docs/design/database-schema.md.
-- ---------------------------------------------------------------------------

-- Capacity: counters are non-negative, total is non-negative, and the sum of
-- reserved + allocated may never exceed the pool's total.
ALTER TABLE "capacity" ADD CONSTRAINT "capacity_total_non_negative_check" CHECK ("total" >= 0);
ALTER TABLE "capacity" ADD CONSTRAINT "capacity_counters_non_negative_check" CHECK ("reserved" >= 0 AND "allocated" >= 0);
ALTER TABLE "capacity" ADD CONSTRAINT "capacity_within_total_check" CHECK ("reserved" + "allocated" <= "total");

-- Products: request quantity must be a whole positive multiple of the
-- increment, and a single request may never exceed the product's cap.
ALTER TABLE "products" ADD CONSTRAINT "products_increment_positive_check" CHECK ("increment" >= 1);
ALTER TABLE "products" ADD CONSTRAINT "products_max_per_request_check" CHECK ("max_per_request" >= "increment");

-- Product resource composition: every unit consumes a positive quantity.
ALTER TABLE "product_resources" ADD CONSTRAINT "product_resources_quantity_per_unit_positive_check" CHECK ("quantity_per_unit" > 0);

-- Quotas: ceiling and counters non-negative; the optional per-customer cap, when
-- present, must be positive. PostgreSQL CHECK passes NULL, so NULL stays valid.
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_ceiling_non_negative_check" CHECK ("ceiling" >= 0);
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_max_per_customer_positive_check" CHECK ("max_per_customer" > 0);
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_reserved_non_negative_check" CHECK ("reserved" >= 0);
ALTER TABLE "quotas" ADD CONSTRAINT "quotas_allocated_non_negative_check" CHECK ("allocated" >= 0);

-- Requests: at least one unit is requested.
ALTER TABLE "requests" ADD CONSTRAINT "requests_quantity_minimum_check" CHECK ("quantity" >= 1);

-- Request resource lines: physical base-unit quantities are positive.
ALTER TABLE "request_resources" ADD CONSTRAINT "request_resources_quantity_positive_check" CHECK ("quantity" > 0);

-- Expiry sweep: only reserved requests are candidates; a partial index keeps the
-- hot path small regardless of total request volume.
CREATE INDEX "requests_status_expiry_reserved_idx" ON "requests" ("status", "expiry") WHERE "status" = 'reserved';
