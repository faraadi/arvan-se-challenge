import './support/throttle-env'

import { randomUUID } from 'node:crypto'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { encodeCursor } from '@/lib/utils/cursor'

import { ensureDatabase } from '../integration/support/harness'

import { expectEnvelope } from './support/assert'
import { resetRequestsState } from './support/reset'
import { createApp, type E2eApp } from './support/app'

import type { Server } from 'node:http'

type WireObject = Record<string, unknown>

/** Field-set whitelist assertion per ADR 0021: exactly these keys, sorted. */
function expectFields(row: WireObject, keys: string[]): void {
	expect(Object.keys(row).sort((a, b) => a.localeCompare(b))).toEqual(
		[...keys].sort((a, b) => a.localeCompare(b)),
	)
}

const REQUEST_FIELDS = [
	'createdAt',
	'expiry',
	'id',
	'productSku',
	'quantity',
	'reasonCode',
	'regionCode',
	'status',
	'updatedAt',
]

/** The exact Persian catalog line for `INVALID_QUERY` (src/i18n/locales/fa/error.json). */
const FA_INVALID_QUERY = 'پارامترهای پرس‌وجو نامعتبر هستند.'

/** The exact Persian catalog line for `INVALID_QUERY` (src/i18n/locales/fa/error.json). */

/**
 * Phase 4 of plan 007: the error surface — cross-customer isolation (no
 * existence leak), terminal-state conflicts with the current status in
 * `data`, the mixed-pagination boundary, message localization, and the
 * submit-bucket rate limit with `Retry-After`.
 *
 * Customer roles (quotas are region-independent, pools in shiraz are
 * abundant): **Bob** owns the lifecycle fixtures (his vm-s row: ceiling 6,
 * active cap 2), **Alice** is the foreign caller, **Carol** hammers the
 * bucket (her vm-m submits are persisted rejections — no quota row — which
 * is exactly why they are safe to fire in a burst). The throttle-env import
 * above must stay first: the `@Throttle` decorators read the env at import
 * time.
 */
describe('Phase 4 errors — isolation, conflicts, localization, rate limit', () => {
	let e2e: E2eApp
	let server: Server
	let bobReserved: WireObject
	let bobRejected: WireObject
	let bobReservedId: string
	let bobRejectedId: string

	function auth(name: 'alice' | 'bob' | 'carol'): Record<string, string> {
		return { Authorization: `Bearer dev-token-${name}` }
	}

	async function bobSubmit(
		body: Record<string, unknown>,
	): Promise<WireObject> {
		const response = await request(server)
			.post('/v1/requests')
			.set(auth('bob'))
			.set('Idempotency-Key', randomUUID())
			.send(body)
			.expect(201)

		return expectEnvelope(response).data as WireObject
	}

	beforeAll(async () => {
		await ensureDatabase()
		await resetRequestsState()
		e2e = await createApp()
		server = e2e.app.getHttpServer() as unknown as Server

		// Lifecycle fixtures, created through the public API like everything
		// else in the e2e suite. A Reserved vm-s (later confirmed for the
		// terminal-conflict tests) and a Rejected vm-m (no quota row).
		const reserved = await bobSubmit({ productSku: 'vm-s', regionCode: 'shiraz', quantity: 1 })
		const rejected = await bobSubmit({ productSku: 'vm-m', regionCode: 'shiraz', quantity: 1 })

		bobReservedId = reserved.id as string
		bobRejectedId = rejected.id as string
		bobReserved = reserved
		bobRejected = rejected
	})

	afterAll(async () => {
		await e2e.close()
	})

	it('creates the lifecycle fixtures as persisted outcomes through the public API', () => {
		expectFields(bobReserved, REQUEST_FIELDS)
		expect(bobReserved.status).toBe('RESERVED')
		expect(bobRejected.status).toBe('REJECTED')
		expect(bobRejected.reasonCode).toBe('NO_QUOTA_ROW')
		expect(bobRejected.expiry).toBeNull()
	})

	it('answers every probe of a foreign id with 404 NOT_FOUND — never 403', async () => {
		// Alice and Bob are different customers: reads, the timeline, and both
		// actions must be indistinguishable from an unknown id (ADR 0015 — no
		// existence leak through the API).
		const read = await request(server)
			.get(`/v1/requests/${bobReservedId}`)
			.set(auth('alice'))
			.expect(404)

		expect(expectEnvelope(read).error).toBe('NOT_FOUND')

		const events = await request(server)
			.get(`/v1/requests/${bobReservedId}/events`)
			.set(auth('alice'))
			.expect(404)

		expect(expectEnvelope(events).error).toBe('NOT_FOUND')

		for (const action of ['confirm', 'cancel'] as const) {
			const response = await request(server)
				.post(`/v1/requests/${bobReservedId}/${action}`)
				.set(auth('alice'))
				.expect(404)

			expect(expectEnvelope(response).error).toBe('NOT_FOUND')
		}
	})

	it('answers an unknown id with the same 404 NOT_FOUND', async () => {
		const response = await request(server)
			.get(`/v1/requests/${randomUUID()}`)
			.set(auth('alice'))
			.expect(404)

		expect(expectEnvelope(response).error).toBe('NOT_FOUND')
	})

	it('conflicts a repeated confirm on the terminal state — current status in data', async () => {
		const confirmation = await request(server)
			.post(`/v1/requests/${bobReservedId}/confirm`)
			.set(auth('bob'))
			.expect(200)

		expect((expectEnvelope(confirmation).data as WireObject).status).toBe('CONFIRMED')

		const repeat = await request(server)
			.post(`/v1/requests/${bobReservedId}/confirm`)
			.set(auth('bob'))
			.expect(409)

		expect(expectEnvelope(repeat, { status: 'CONFIRMED' }).error).toBe('TERMINAL_STATE_CONFLICT')

		const cancel = await request(server)
			.post(`/v1/requests/${bobReservedId}/cancel`)
			.set(auth('bob'))
			.expect(409)

		expect(expectEnvelope(cancel, { status: 'CONFIRMED' }).error).toBe('TERMINAL_STATE_CONFLICT')
	})

	it('conflicts every action on a persisted rejection', async () => {
		// A REJECTED row is terminal from birth (ADR 0009): no action may
		// resurrect it, including the one that produced it.
		for (const action of ['confirm', 'cancel'] as const) {
			const response = await request(server)
				.post(`/v1/requests/${bobRejectedId}/${action}`)
				.set(auth('bob'))
				.expect(409)

			expect(expectEnvelope(response, { status: 'REJECTED' }).error).toBe('TERMINAL_STATE_CONFLICT')
		}
	})

	it('rejects a below-minimum quantity with 400 QUANTITY_BELOW_MINIMUM', async () => {
		// The dedicated boundary code for quantity < 1 (docs/design/api.md):
		// the value rule is the controller's, past the structural INVALID_BODY
		// net — a zero is a well-formed integer below the allowed minimum.
		const response = await request(server)
			.post('/v1/requests')
			.set(auth('alice'))
			.set('Idempotency-Key', randomUUID())
			.send({ productSku: 'vm-s', regionCode: 'shiraz', quantity: 0 })
			.expect(400)

		expect(expectEnvelope(response).error).toBe('QUANTITY_BELOW_MINIMUM')
	})

	it('rejects mixed pagination modes with 400 INVALID_QUERY', async () => {
		const cursor = encodeCursor({ createdAt: new Date(), id: randomUUID() })

		const withCursor = await request(server)
			.get(`/v1/requests?offset=0&cursor=${encodeURIComponent(cursor)}`)
			.set(auth('alice'))
			.expect(400)

		expect(expectEnvelope(withCursor).error).toBe('INVALID_QUERY')

		const withSince = await request(server)
			.get('/v1/requests?offset=0&since=2026-01-01T00:00:00Z')
			.set(auth('alice'))
			.expect(400)

		expect(expectEnvelope(withSince).error).toBe('INVALID_QUERY')
	})

	it('localizes the message to Persian on Accept-Language: fa', async () => {
		const response = await request(server)
			.get('/v1/requests?offset=0&since=2026-01-01T00:00:00Z')
			.set(auth('alice'))
			.set('Accept-Language', 'fa')
			.expect(400)

		// The machine code stays stable across languages; only `message` turns.
		expect(expectEnvelope(response)).toMatchObject({ error: 'INVALID_QUERY', message: FA_INVALID_QUERY })
	})

	it('rate-limits the submit bucket with 429 and a Retry-After header', async () => {
		// The bucket is per token and in-memory per app instance, and this
		// file pinned THROTTLE_SUBMIT_PER_MIN=10 at import time. Carol has
		// made no POSTs yet, so exactly her first ten go through (each a
		// persisted NO_QUOTA_ROW rejection — rejections consume the bucket
		// too: the limit protects the submit machinery, not the outcome).
		for (let i = 0; i < 10; i += 1) {
			const allowed = await request(server)
				.post('/v1/requests')
				.set(auth('carol'))
				.set('Idempotency-Key', randomUUID())
				.send({ productSku: 'vm-m', regionCode: 'shiraz', quantity: 1 })

			expect(allowed.status, `burst ${String(i + 1)} must pass the bucket`).toBe(201)
			expect((expectEnvelope(allowed).data as WireObject).reasonCode).toBe('NO_QUOTA_ROW')
		}

		const limited = await request(server)
			.post('/v1/requests')
			.set(auth('carol'))
			.set('Idempotency-Key', randomUUID())
			.send({ productSku: 'vm-m', regionCode: 'shiraz', quantity: 1 })
			.expect(429)

		expect(expectEnvelope(limited).error).toBe('RATE_LIMITED')
		expect(
			Number.parseInt(limited.headers['retry-after']!, 10),
			'the guard must send the plain Retry-After header',
		).toBeGreaterThanOrEqual(1)
	})

	it('never leaks internals on any envelope of this suite', async () => {
		// The whitelist holds on the post-throttle reads too: no ownership
		// columns, no idempotency internals (ADR 0021).
		const events = await request(server)
			.get(`/v1/requests/${bobRejectedId}/events`)
			.set(auth('bob'))
			.expect(200)
		const rows = expectEnvelope(events).data as WireObject[]

		for (const row of rows) {
			expectFields(row, ['actor', 'fromStatus', 'id', 'occurredAt', 'reason', 'toStatus'])
		}
		expect(JSON.stringify(rows)).not.toMatch(/customerId|productId|regionId|payloadHash|idempotencyKey/)
	})
})
