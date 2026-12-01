/**
 * The single response envelope carried by every API response — success and
 * error, every status code (ADR 0015, docs/design/api.md). These helpers are
 * the only constructors: no controller or service ever builds the envelope by
 * hand; the interceptor and exception filters in `lib/` apply them.
 */
import type { Envelope } from '@/types/envelope.types'

export function successEnvelope<T>(
	data: T | null,
	meta: Record<string, unknown> = {},
): Envelope<T> {
	return { data, meta, ok: true }
}

export function errorEnvelope(
	code: string,
	message: string,
	data: unknown = null,
	meta: Record<string, unknown> = {},
): Envelope<unknown> {
	return { data, meta, ok: false, message, error: code }
}

/**
 * Brand for the internal controller-result carrier `MetaResult`. A symbol key
 * is non-colliding, so a controller can return arbitrary objects without ever
 * being mistaken for a paginated result.
 */
const META_RESULT = Symbol('meta-result')

/**
 * A controller's way to attach pagination/advisory `meta` without building the
 * wire envelope itself: `return withMeta(rows, { nextCursor, hasMore })`. The
 * interceptor unwraps it into `{ data, meta, ok: true }`.
 */
export interface MetaResult<T> {
	data: T
	meta: Record<string, unknown>
	[META_RESULT]: true
}

export function withMeta<T>(data: T, meta: Record<string, unknown>): MetaResult<T> {
	return { data, meta, [META_RESULT]: true }
}

export function isMetaResult(value: unknown): value is MetaResult<unknown> {
	return (
		typeof value === 'object'
		&& value !== null
		&& (value as Partial<MetaResult<unknown>>)[META_RESULT] === true
	)
}
