import { IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator'

/** * Body of `POST /v1/requests` (docs/design/api.md). The DTO owns only the */
export class CreateRequestDto {
	@IsString()
	@IsNotEmpty()
	productSku: string

	@IsString()
	@IsNotEmpty()
	regionCode: string

	@IsInt()
	quantity: number

	@IsOptional()
	@IsInt()
	reservationTtlSeconds?: number
}
