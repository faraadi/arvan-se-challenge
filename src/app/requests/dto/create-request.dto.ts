import { IsInt, IsNotEmpty, IsOptional, IsString, Max } from 'class-validator'

/** Body of `POST /v1/requests`. Format rules here; value rules are the controller's. */
export class CreateRequestDto {
	@IsString()
	@IsNotEmpty()
	productSku: string

	@IsString()
	@IsNotEmpty()
	regionCode: string

	@IsInt()
	// Past the safe-integer range a JS number loses precision before the
	// bigint conversion — reject instead of silently rounding (plan 009, C5).
	@Max(Number.MAX_SAFE_INTEGER)
	quantity: number

	@IsOptional()
	@IsInt()
	reservationTtlSeconds?: number
}
