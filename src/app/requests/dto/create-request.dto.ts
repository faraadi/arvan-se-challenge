import { IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator'

/**
 * Body of `POST /v1/requests` (docs/design/api.md). The DTO owns only the
 * format rules; the value rules live in the requests controller: a `quantity`
 * below 1 maps to the dedicated boundary code `QUANTITY_BELOW_MINIMUM` (the
 * shared global pipe runs first and must not preempt that code with a generic
 * 400, so the field deliberately carries no `@Min`), and a TTL below 1 is not
 * a valid override.
 */
export class CreateRequestDto {
	@IsString()
	@IsNotEmpty()
	productSku!: string

	@IsString()
	@IsNotEmpty()
	regionCode!: string

	@IsInt()
	quantity!: number

	@IsOptional()
	@IsInt()
	reservationTtlSeconds?: number
}
