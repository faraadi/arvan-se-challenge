import { Inject, Injectable } from '@nestjs/common'

import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { CapacityRepository } from '@/app/capacity/providers/capacity.repository'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ResourcesService } from '@/app/catalog/resources/providers/resources.service'

import type { Prisma } from '@prisma/client'
import type { ProductBundleLineView, ProductView } from '@/app/catalog/products/types/product.types'
import type {
	CapacityPoolKey,
	CapacityResourceView,
	CapacityRow,
	CapacityView,
	ReservationItem,
} from '@/app/capacity/types/capacity.types'

/**
 * Canonical lock order for capacity rows: resource id, then region id, both
 * ascending and lexicographic. Every transaction takes pools in this order so
 * overlapping bundles cannot form a deadlock cycle (ADR 0013 lock order).
 */
function compareCanonical(a: ReservationItem, b: ReservationItem): number {
	if (a.resourceId !== b.resourceId) {
		return a.resourceId < b.resourceId ? -1 : 1
	}

	if (a.regionId !== b.regionId) {
		return a.regionId < b.regionId ? -1 : 1
	}

	return 0
}

/** Sorts a copy — the caller's items are never reordered in place. */
function canonicalOrder(items: ReservationItem[]): ReservationItem[] {
	return [...items].sort(compareCanonical)
}

function unitsFor(
	line: ProductBundleLineView,
	availableByResource: Map<string, bigint>,
): bigint {
	const available = availableByResource.get(line.resourceId) ?? 0n

	return available / line.quantityPerUnit
}

/**
 * Whole units a product could still order: the floor of the tightest bundle
 * line. A bundle resource with no pool, or an exhausted resource, yields zero.
 * BigInt division truncates, so floor comes free — quantities never become
 * floating-point numbers.
 */
function maxOrderableUnits(
	product: ProductView,
	availableByResource: Map<string, bigint>,
): bigint {
	const [first, ...rest] = product.resources

	if (first === undefined) {
		return 0n
	}

	let max = unitsFor(first, availableByResource)
	for (const line of rest) {
		const units = unitsFor(line, availableByResource)
		if (units < max) {
			max = units
		}
	}

	return max
}

/**
 * Owns the `capacity` table. All counter writes go through the repository on
 * the caller's transaction, in canonical order; the availability view is a
 * plain, advisory read that joins catalog data in memory.
 */
@Injectable()
export class CapacityService {
	constructor(
		@Inject(CapacityRepository) private readonly capacity: CapacityRepository,
		@Inject(RegionsService) private readonly regions: RegionsService,
		@Inject(ResourcesService) private readonly resources: ResourcesService,
		@Inject(ProductsService) private readonly products: ProductsService,
	) {}

	/** Submit gate 6: reserve every bundle line atomically, in canonical order. */
	async reserveBundle(tx: Prisma.TransactionClient, items: ReservationItem[]): Promise<void> {
		for (const item of canonicalOrder(items)) {
			await this.capacity.reserve(tx, item)
		}
	}

	/** Confirm: move reserved capacity into allocated, in canonical order. */
	async commitReservation(tx: Prisma.TransactionClient, items: ReservationItem[]): Promise<void> {
		for (const item of canonicalOrder(items)) {
			await this.capacity.commit(tx, item)
		}
	}

	/** Cancel and expiry: return reserved capacity to the pool, in canonical order. */
	async releaseReservation(tx: Prisma.TransactionClient, items: ReservationItem[]): Promise<void> {
		for (const item of canonicalOrder(items)) {
			await this.capacity.release(tx, item)
		}
	}

	/** Submit gate 1: every bundle resource must have a pool in the region. */
	async poolsExist(items: CapacityPoolKey[]): Promise<boolean> {
		if (items.length === 0) {
			return true
		}

		const count = await this.capacity.countPools(items)

		return count === items.length
	}

	/** Advisory availability read — no transaction, no locks (invariant 3). */
	async availability(regionCode: string): Promise<CapacityView> {
		const region = await this.regions.getRegionByCode(regionCode)
		const [resources, products, rows] = await Promise.all([
			this.resources.listResources(),
			this.products.listProducts(regionCode),
			this.capacity.findByRegion(region.id),
		])

		const pools = new Map<string, CapacityRow>()
		for (const row of rows) {
			pools.set(row.resourceId, row)
		}

		const availableByResource = new Map<string, bigint>()
		const resourceViews: CapacityResourceView[] = []
		for (const resource of resources) {
			const pool = pools.get(resource.id)
			if (pool === undefined) {
				continue
			}

			const available = pool.total - pool.reserved - pool.allocated
			availableByResource.set(resource.id, available)
			resourceViews.push({
				resourceId: resource.id,
				code: resource.code,
				name: resource.name,
				baseUnit: resource.baseUnit,
				total: pool.total,
				reserved: pool.reserved,
				allocated: pool.allocated,
				available,
			})
		}

		return {
			resources: resourceViews,
			products: products.map(product => ({
				productId: product.id,
				sku: product.sku,
				name: product.name,
				maxOrderableUnits: maxOrderableUnits(product, availableByResource),
			})),
		}
	}
}
