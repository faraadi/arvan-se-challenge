import { PrismaClient } from '@prisma/client'

/**
 * Operator-facing reconciliation check. Compares the maintained capacity and
 * quota counters against the request facts using the two canonical queries in
 * docs/design/database-schema.md §Reconciliation.
 *
 * Exits 0 only when every drift on every row is exactly zero; any drift (or a
 * query failure) sets the process exit code to 1.
 */

const prisma = new PrismaClient()

interface CapacityDriftRow {
	resource_id: string
	region_id: string
	reserved_drift: unknown
	allocated_drift: unknown
}

interface QuotaDriftRow {
	customer_id: string
	product_id: string
	reserved_drift: unknown
	allocated_drift: unknown
}

/**
 * PostgreSQL SUM(bigint) yields numeric, which Prisma surfaces as Decimal.
 * Convert through the decimal text representation so no floating-point step
 * is ever involved. Numbers are accepted only when they are safe integers.
 */
function toBigInt(value: unknown, field: string): bigint {
	if (typeof value === 'bigint') {
		return value
	}
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) {
			throw new Error(`${field} is not a safe integer: ${String(value)}`)
		}
		return BigInt(value)
	}
	const text = typeof value === 'string' ? value : String(value)
	if (!/^-?\d+$/.test(text)) {
		throw new Error(`${field} is not an integer: ${text}`)
	}
	return BigInt(text)
}

function hasDrift(...drifts: bigint[]): boolean {
	return drifts.some(drift => drift !== 0n)
}

function labelFor(
	labels: ReadonlyMap<string, string>,
	id: string,
): string {
	return labels.get(id) ?? id
}

async function loadLabels(): Promise<{
	capacities: Map<string, string>
	quotas: Map<string, string>
}> {
	const [resources, regions, customers, products] = await Promise.all([
		prisma.resource.findMany({ select: { id: true, code: true } }),
		prisma.region.findMany({ select: { id: true, code: true } }),
		prisma.customer.findMany({ select: { id: true, name: true } }),
		prisma.product.findMany({ select: { id: true, sku: true } }),
	])

	const resourceCodes = new Map(resources.map(row => [row.id, row.code]))
	const regionCodes = new Map(regions.map(row => [row.id, row.code]))
	const customerNames = new Map(customers.map(row => [row.id, row.name]))
	const productSkus = new Map(products.map(row => [row.id, row.sku]))

	const capacities = new Map<string, string>()
	for (const [resourceId, resourceCode] of resourceCodes) {
		for (const [regionId, regionCode] of regionCodes) {
			capacities.set(`${resourceId}:${regionId}`, `${resourceCode}/${regionCode}`)
		}
	}

	const quotas = new Map<string, string>()
	for (const [customerId, customerName] of customerNames) {
		for (const [productId, productSku] of productSkus) {
			quotas.set(`${customerId}:${productId}`, `${customerName}/${productSku}`)
		}
	}

	return { capacities, quotas }
}

async function reconcile(): Promise<void> {
	const [capacityRows, quotaRows, labels] = await Promise.all([
		prisma.$queryRaw<CapacityDriftRow[]>`
			SELECT c.resource_id, c.region_id,
			       c.reserved  - COALESCE(f.sum_reserved, 0)  AS reserved_drift,
			       c.allocated - COALESCE(f.sum_allocated, 0) AS allocated_drift
			FROM capacity c
			LEFT JOIN (
			  SELECT rr.resource_id, r.region_id,
			         SUM(rr.quantity) FILTER (WHERE r.status = 'reserved')   AS sum_reserved,
			         SUM(rr.quantity) FILTER (WHERE r.status = 'confirmed')  AS sum_allocated
			  FROM request_resources rr
			  JOIN requests r ON r.id = rr.request_id
			  WHERE r.status IN ('reserved', 'confirmed')
			  GROUP BY rr.resource_id, r.region_id
			) f ON f.resource_id = c.resource_id AND f.region_id = c.region_id
		`,
		prisma.$queryRaw<QuotaDriftRow[]>`
			SELECT q.customer_id, q.product_id,
			       q.reserved  - COALESCE(f.sum_reserved, 0)  AS reserved_drift,
			       q.allocated - COALESCE(f.sum_allocated, 0) AS allocated_drift
			FROM quotas q
			LEFT JOIN (
			  SELECT customer_id, product_id,
			         SUM(quantity) FILTER (WHERE status = 'reserved')   AS sum_reserved,
			         SUM(quantity) FILTER (WHERE status = 'confirmed')  AS sum_allocated
			  FROM requests
			  WHERE status IN ('reserved', 'confirmed')
			  GROUP BY customer_id, product_id
			) f ON f.customer_id = q.customer_id AND f.product_id = q.product_id
		`,
		loadLabels(),
	])

	let driftedRows = 0

	const capacityChecks = capacityRows.map((row) => {
		const reservedDrift = toBigInt(row.reserved_drift, 'capacity.reserved_drift')
		const allocatedDrift = toBigInt(row.allocated_drift, 'capacity.allocated_drift')
		const drifted = hasDrift(reservedDrift, allocatedDrift)
		if (drifted) {
			driftedRows += 1
		}
		return {
			label: labelFor(
				labels.capacities,
				`${row.resource_id}:${row.region_id}`,
			),
			reservedDrift,
			allocatedDrift,
			drifted,
		}
	})

	const quotaChecks = quotaRows.map((row) => {
		const reservedDrift = toBigInt(row.reserved_drift, 'quota.reserved_drift')
		const allocatedDrift = toBigInt(row.allocated_drift, 'quota.allocated_drift')
		const drifted = hasDrift(reservedDrift, allocatedDrift)
		if (drifted) {
			driftedRows += 1
		}
		return {
			label: labelFor(labels.quotas, `${row.customer_id}:${row.product_id}`),
			reservedDrift,
			allocatedDrift,
			drifted,
		}
	})

	capacityChecks.sort((a, b) => a.label.localeCompare(b.label))
	quotaChecks.sort((a, b) => a.label.localeCompare(b.label))

	for (const check of capacityChecks) {
		process.stdout.write(
			`capacity ${check.label}: reserved_drift=${check.reservedDrift} `
			+ `allocated_drift=${check.allocatedDrift}${check.drifted ? ' DRIFT' : ''}\n`,
		)
	}
	for (const check of quotaChecks) {
		process.stdout.write(
			`quota ${check.label}: reserved_drift=${check.reservedDrift} `
			+ `allocated_drift=${check.allocatedDrift}${check.drifted ? ' DRIFT' : ''}\n`,
		)
	}

	if (driftedRows > 0) {
		process.stdout.write(
			`Reconciliation FAILED: ${driftedRows} drifted row(s) across `
			+ `${capacityChecks.length} capacity rows and ${quotaChecks.length} quota rows\n`,
		)
		process.exitCode = 1
		return
	}

	process.stdout.write(
		`Reconciliation OK: ${capacityChecks.length} capacity rows and `
		+ `${quotaChecks.length} quota rows checked, zero drift\n`,
	)
}

async function main(): Promise<void> {
	try {
		await reconcile()
	}
	finally {
		await prisma.$disconnect()
	}
}

main().catch((error: unknown) => {
	const detail = error instanceof Error
		? (error.stack ?? error.message)
		: String(error)
	process.stderr.write(`Reconciliation failed: ${detail}\n`)
	process.exitCode = 1
})
