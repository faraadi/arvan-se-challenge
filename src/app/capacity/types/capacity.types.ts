/** One resource draw against a region's capacity pool, in the resource's base unit. */
export interface ReservationItem {
	resourceId: string
	regionId: string
	qty: bigint
}

/** Identifies one (resource, region) capacity pool. */
export interface CapacityPoolKey {
	resourceId: string
	regionId: string
}

/** A plain capacity row, as read from the `capacity` table for one region. */
export interface CapacityRow {
	resourceId: string
	total: bigint
	reserved: bigint
	allocated: bigint
}

/** One resource line of the advisory availability view. */
export interface CapacityResourceView {
	resourceId: string
	code: string
	name: string
	baseUnit: string
	total: bigint
	reserved: bigint
	allocated: bigint
	available: bigint
}

/** One product line of the advisory availability view. */
export interface CapacityProductView {
	productId: string
	sku: string
	name: string
	maxOrderableUnits: bigint
}

/**
 * The advisory availability projection for a region: current capacity rows and
 * what each offered product could still order. Never authoritative — the
 * submit transaction is (invariant 3).
 */
export interface CapacityView {
	resources: CapacityResourceView[]
	products: CapacityProductView[]
}
