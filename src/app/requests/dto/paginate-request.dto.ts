import { Transform } from 'class-transformer'
import { RequestStatus } from '@prisma/client'
import { IsIn, IsInt, IsOptional, IsRFC3339, IsString, Max, Min } from 'class-validator'

/**
 * Query of `GET /v1/requests` (docs/design/api.md, ADR 0015): two pagination
 * modes for two audiences. Which mode applies is decided by the controller
 * from the presence of `cursor`/`since` versus `offset` — the DTO only binds
 * each field's own format. `since` stays a string here; the controller turns
 * it into the `Date` the service filter needs.
 *
 * Query strings arrive as text, so each number field is coerced explicitly
 * before the integer checks; absent fields stay `undefined` (the guard in the
 * transform matters: pipes run the DTO more than once per request — a global
 * and a param-level ValidationPipe — and `Number(undefined)` must not turn a
 * merely unset field into `NaN`).
 */
export class PaginateRequestDto {
	/** Opaque keyset anchor of the last row (`createdAt, id`, base64url). */
	@IsOptional()
	@IsString()
	cursor?: string

	@IsOptional()
	@IsRFC3339()
	since?: string

	@IsOptional()
	@Transform(({ value }) => (value === undefined ? undefined : Number(value)))
	@IsInt()
	@Min(0)
	offset?: number

	@IsOptional()
	@Transform(({ value }) => (value === undefined ? undefined : Number(value)))
	@IsInt()
	@Min(1)
	@Max(200)
	limit?: number

	@IsOptional()
	@IsIn(Object.values(RequestStatus))
	status?: RequestStatus

	@IsOptional()
	@IsString()
	productSku?: string
}
