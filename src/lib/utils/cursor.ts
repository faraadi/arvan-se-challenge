import { AppException } from '@/lib/utils/app.exception'

import type { CursorPayload } from '@/types/cursor.types'

/**
 * Opaque keyset cursor for `GET /v1/requests` (docs/design/api.md). The
 * payload is `<createdAt ISO>,<id>` encoded as base64url so it is safe in a
 * query string. Decoding is strict: malformed input, a non-canonical
 * timestamp, or an empty id raises `INVALID_QUERY` instead of crashing.
 */
export function encodeCursor(payload: CursorPayload): string {
	const raw = `${payload.createdAt.toISOString()},${payload.id}`

	return Buffer.from(raw, 'utf8').toString('base64url')
}

export function decodeCursor(raw: string): CursorPayload {
	// `Buffer.from(..., 'base64url')` is permissive: it ignores invalid
	// characters and non-canonical trailing bits. A malformed client cursor
	// could therefore decode to a different (possibly valid) anchor. Require
	// the canonical, unpadded base64url alphabet and a byte-for-byte
	// re-encoding before trusting the payload.
	if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
		throw new AppException('INVALID_QUERY')
	}

	const bytes = Buffer.from(raw, 'base64url')

	if (bytes.toString('base64url') !== raw) {
		throw new AppException('INVALID_QUERY')
	}

	const decoded = bytes.toString('utf8')
	const separator = decoded.indexOf(',')
	if (separator <= 0) {
		throw new AppException('INVALID_QUERY')
	}

	const iso = decoded.slice(0, separator)
	const id = decoded.slice(separator + 1)
	const createdAt = parseStrictIso(iso)

	if (createdAt === null || id === '') {
		throw new AppException('INVALID_QUERY')
	}

	return { createdAt, id }
}

function parseStrictIso(iso: string): Date | null {
	const date = new Date(iso)

	if (Number.isNaN(date.getTime()) || date.toISOString() !== iso) {
		return null
	}

	return date
}
