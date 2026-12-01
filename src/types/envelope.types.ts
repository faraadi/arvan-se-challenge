/**
 * The single response envelope carried by every API response — success and
 * error, every status code (ADR 0015, docs/design/api.md).
 */
export interface Envelope<T> {
	data: T | null
	meta: Record<string, unknown>
	ok: boolean
	message?: string
	error?: string
}
