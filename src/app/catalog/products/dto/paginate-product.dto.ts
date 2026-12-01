import { Transform } from 'class-transformer'
import { IsInt, IsOptional, Max, Min } from 'class-validator'

/** Offset pagination for `GET /v1/products` (ADR 0015: the catalog uses offset mode). */
export class PaginateProductDto {
	@IsOptional()
	@Transform(({ value }) => (value === undefined ? undefined : Number(value)))
	@IsInt()
	@Min(1)
	@Max(200)
	limit?: number

	@IsOptional()
	@Transform(({ value }) => (value === undefined ? undefined : Number(value)))
	@IsInt()
	@Min(0)
	offset?: number
}
