import { Expose } from 'class-transformer'

/**
 * Wire shape of one region (ADR 0021): a field exists on the wire only if it
 * is declared here with `@Expose()`. The ORM row never reaches the API.
 */
export class RegionResponseDto {
	@Expose()
	id!: string

	@Expose()
	code!: string

	@Expose()
	name!: string
}
