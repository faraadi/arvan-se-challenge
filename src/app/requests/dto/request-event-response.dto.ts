import { Expose, Transform } from 'class-transformer'

/**
 * Wire shape of one row of the append-only event timeline (ADR 0021). The
 * opening event carries `fromStatus: null` — the transform-free fields keep
 * the null exactly as the service returned it.
 */
export class RequestEventResponseDto {
	@Expose()
	id!: string

	@Expose()
	fromStatus!: string | null

	@Expose()
	toStatus!: string

	@Expose()
	actor!: string

	@Expose()
	reason!: string | null

	/** RFC 3339 UTC string (ADR 0008). */
	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	occurredAt!: string
}
