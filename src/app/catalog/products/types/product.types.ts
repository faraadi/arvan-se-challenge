/** One line of a Product's Resource Bundle, in base units per product unit. */
export interface ProductBundleLineView {
	resourceId: string
	quantityPerUnit: bigint
}

/** A Product row with its bundle preloaded, as read from the catalog tables. */
export interface ProductWithBundle {
	id: string
	sku: string
	name: string
	isActive: boolean
	increment: bigint
	maxPerRequest: bigint
	resources: ProductBundleLineView[]
}

/**
 * The catalog's public projection of a Product and its bundle. Quantities stay
 * `bigint` end to end — no floating-point capacity arithmetic anywhere.
 */
export interface ProductView {
	id: string
	sku: string
	name: string
	isActive: boolean
	increment: bigint
	maxPerRequest: bigint
	resources: ProductBundleLineView[]
}
