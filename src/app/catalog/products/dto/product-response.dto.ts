import { Expose, Transform, Type } from 'class-transformer'

/**
 * One bundle line on the wire: the resource id and how many base units one
 * product unit consumes.
 */
export class ProductBundleLineResponseDto {
	@Expose()
	resourceId!: string

	/**
	 * bigint → JSON number (ADR 0021): `JSON.stringify` of a BigInt throws, and
	 * every seeded quantity sits far inside the 2^53 safe range.
	 */
	@Expose()
	@Transform(({ value }) => Number(value))
	quantityPerUnit!: number
}

/**
 * Wire shape of one product with its sales policy and per-unit bundle
 * (ADR 0021). Quantities stay `bigint` through the service layer and become
 * JSON numbers exactly here.
 */
export class ProductResponseDto {
	@Expose()
	id!: string

	@Expose()
	sku!: string

	@Expose()
	name!: string

	@Expose()
	isActive!: boolean

	@Expose()
	@Transform(({ value }) => Number(value))
	increment!: number

	@Expose()
	@Transform(({ value }) => Number(value))
	maxPerRequest!: number

	/** `@Type` makes class-transformer recurse into the nested lines. */
	@Expose()
	@Type(() => ProductBundleLineResponseDto)
	resources!: ProductBundleLineResponseDto[]
}
