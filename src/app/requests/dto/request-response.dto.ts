import { Expose, Transform } from 'class-transformer'

/**
 * Wire shape of one Request (ADR 0021, docs/design/api.md). Exactly these nine
 * fields exist on the wire: ownership (`customerId`, `productId`, `regionId`)
 * and the idempotency internals (`payloadHash`, the key itself) stay behind
 * the boundary because `excludeExtraneousValues` keeps only what this class
 * declares `@Expose()`.
 */
export class RequestResponseDto {
	@Expose()
	id!: string

	@Expose()
	status!: string

	@Expose()
	productSku!: string

	@Expose()
	regionCode!: string

	/**
	 * bigint → JSON number (ADR 0021): `JSON.stringify` of a BigInt throws,
	 * and every quantity sits far inside the 2^53 safe range.
	 */
	@Expose()
	@Transform(({ value }) => Number(value))
	quantity!: number

	/** RFC 3339 UTC string while Reserved, `null` otherwise (ADR 0008). */
	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	expiry!: string | null

	/** The persisted rejection reason, `null` unless status is Rejected. */
	@Expose()
	reasonCode!: string | null

	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	createdAt!: string

	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	updatedAt!: string
}
