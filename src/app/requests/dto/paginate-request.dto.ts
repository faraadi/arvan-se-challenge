import { Transform } from 'class-transformer'
import { RequestStatus } from '@prisma/client'
import { IsIn, IsInt, IsOptional, IsRFC3339, IsString, Max, Min } from 'class-validator'

/** Query of `GET /v1/requests` (docs/design/api.md, ADR 0015): two pagination modes for two audiences. */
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
