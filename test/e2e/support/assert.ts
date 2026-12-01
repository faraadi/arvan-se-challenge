import { expect } from 'vitest'

import type { Response } from 'supertest'

/**
 * Asserts the envelope contract (docs/design/api.md, ADR 0015) on a raw
 * supertest response: the body must carry EXACTLY the envelope keys — no
 * extra, no missing. Success is `{ data, meta, ok }` with `ok: true`; an
 * error response adds `message` (human text) and `error` (machine code).
 *
 * `expectedErrorData` is for the one error family that carries a payload —
 * the `TERMINAL_STATE_CONFLICT` 409 documents the current status in `data`
 * (docs/design/api.md). Pass the expected object to assert it; omit it for
 * the default `data: null` errors.
 *
 * Returns the parsed body so tests can assert `data`/`meta` without a second
 * access.
 */
export function expectEnvelope(
	response: Response,
	expectedErrorData?: unknown,
): Record<string, unknown> {
	const body = response.body as Record<string, unknown>
	const keys = Object.keys(body).sort((a, b) => a.localeCompare(b))

	if (body.ok === true) {
		expect(keys, 'success envelope must carry exactly data, meta, ok').toEqual([
			'data',
			'meta',
			'ok',
		])
	}
	else {
		expect(keys, 'error envelope must carry exactly data, error, message, meta, ok').toEqual([
			'data',
			'error',
			'message',
			'meta',
			'ok',
		])
		expect(body.ok, 'error envelope must have ok: false').toBe(false)
		expect(typeof body.message, 'error message must be human text').toBe('string')
		expect(typeof body.error, 'error envelope must carry the machine code').toBe('string')

		if (expectedErrorData === undefined) {
			expect(body.data, 'this error carries no data').toBeNull()
		}
		else {
			expect(body.data, 'error data must match the documented shape').toEqual(expectedErrorData)
		}
	}

	return body
}
