/**
 * The single response envelope carried by every API response — success and
 * error, every status code (ADR 0015, docs/design/api.md).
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

/** Brand for the internal controller-result carrier `MetaResult`: a symbol key cannot collide with payload objects. */
const META_RESULT = Symbol('meta-result')

/** A controller's way to attach pagination/advisory `meta` without building the wire envelope itself. */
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
