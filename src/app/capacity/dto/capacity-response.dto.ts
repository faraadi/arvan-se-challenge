import { Expose, Transform, Type } from 'class-transformer'

/**
 * One resource pool line of the advisory availability view. Counters are
 * bigint in the service layer and become JSON numbers exactly here (ADR 0021).
 */
export class CapacityResourceResponseDto {
	@Expose()
	resourceId!: string

	@Expose()
	code!: string

	@Expose()
	name!: string

	@Expose()
	baseUnit!: string

	@Expose()
	@Transform(({ value }) => Number(value))
	total!: number

	@Expose()
	@Transform(({ value }) => Number(value))
	reserved!: number

	@Expose()
	@Transform(({ value }) => Number(value))
	allocated!: number

	@Expose()
	@Transform(({ value }) => Number(value))
	available!: number
}

/**
 * One product line: how many whole units the product could still order —
 * the derived, advisory read from ADR 0015.
 */
export class CapacityProductResponseDto {
	@Expose()
	productId!: string

	@Expose()
	sku!: string

	@Expose()
	name!: string

	@Expose()
	@Transform(({ value }) => Number(value))
	maxOrderableUnits!: number
}

/**
 * Wire shape of `GET /v1/capacity` (ADR 0021). Advisory by design — the
 * authoritative capacity check happens inside the submit transaction.
 */
export class CapacityResponseDto {
	/** `@Type` makes class-transformer recurse into the nested views. */
	@Expose()
	@Type(() => CapacityResourceResponseDto)
	resources!: CapacityResourceResponseDto[]

	@Expose()
	@Type(() => CapacityProductResponseDto)
	products!: CapacityProductResponseDto[]
}
