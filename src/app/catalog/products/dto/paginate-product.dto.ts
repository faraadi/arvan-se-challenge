import { Transform } from 'class-transformer'
import { IsInt, IsOptional, Max, Min } from 'class-validator'

/**
 * Offset pagination for `GET /v1/products` (ADR 0015: the catalog uses offset
 * mode). Query strings arrive as text, so each field is coerced explicitly
 * before the integer checks; absent fields stay `undefined` (the guard in the
 * transform matters: pipes run the DTO more than once per request — a global
 * and a param-level ValidationPipe — and `Number(undefined)` must not turn a
 * merely unset field into `NaN`) and fall back to the controller defaults
 * (50 / 0).
 */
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
