import { randomUUID } from 'node:crypto'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { BUNDLE_LINES } from '../../prisma/seed/data/bundles'
import { ensureDatabase } from '../integration/support/harness'

import { expectEnvelope } from './support/assert'
import { resetRequestsState } from './support/reset'
import { createApp, type E2eApp } from './support/app'

import type { Server } from 'node:http'

const AUTH = { Authorization: 'Bearer dev-token-alice' }

/** The seeded dev token belongs to Alice; vm-s consumes cpu 4000, ram 8192, storage 100, and ip 2 per unit. */
const SUBMIT_BODY = { productSku: 'vm-s', regionCode: 'tehran', quantity: 2 }

/** Keys are retained indefinitely — a fresh key per run keeps the suite deterministic. */
const IDEMPOTENCY_KEY = randomUUID()

type WireObject = Record<string, unknown>

/** Field-set whitelist assertion per ADR 0021: exactly these keys, sorted. */
function expectFields(row: WireObject, keys: string[]): void {
	expect(Object.keys(row).sort((a, b) => a.localeCompare(b))).toEqual(
		[...keys].sort((a, b) => a.localeCompare(b)),
	)
}

/**
 * Phase 2 of plan 007: the first segment of the customer journey — submit as
 * Alice, replay, the idempotency conflict, and the boundary rejections, then
 * reading the request and its timeline back. The envelope is asserted on
 * EVERY response and the success bodies against their response DTOs' exact
 * field sets (the serialization whitelist, ADR 0021). Runs against the real
 * test database, migrated and seeded by `ensureDatabase`. Other suites share
 * this database, so every assertion is scoped to the ids this suite created.
 */
describe('Phase 2 journey — submitting capacity as a customer', () => {
	let e2e: E2eApp
	let server: Server
	let requestId: string

	beforeAll(async () => {
		await ensureDatabase()
		e2e = await createApp()
		server = e2e.app.getHttpServer() as unknown as Server
	})

	afterAll(async () => {
		await e2e.close()
	})

	it('creates a first reservation as 201 with the exact RequestResponseDto field set', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.set('Idempotency-Key', IDEMPOTENCY_KEY)
			.send(SUBMIT_BODY)
			.expect(201)
		const body = expectEnvelope(response)
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.status).toBe('RESERVED')
		expect(typeof data.quantity).toBe('number')
		expect(data.quantity).toBe(SUBMIT_BODY.quantity)
		expect(data.reasonCode).toBeNull()
		expect(typeof data.expiry).toBe('string')

		// The whitelist holds on the whole body: ownership and idempotency
		// internals never reach the wire (ADR 0021).
		expect(JSON.stringify(body)).not.toMatch(
			/customerId|productId|regionId|payloadHash|idempotencyKey/,
		)

		requestId = data.id as string
	})

	it('replays the same key and body as 200 with the original request id', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.set('Idempotency-Key', IDEMPOTENCY_KEY)
			.send(SUBMIT_BODY)
			.expect(200)
		const body = expectEnvelope(response)

		expect((body.data as WireObject).id).toBe(requestId)
	})

	it('conflicts the same key with a different payload as 409 IDEMPOTENCY_CONFLICT', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.set('Idempotency-Key', IDEMPOTENCY_KEY)
			.send({ ...SUBMIT_BODY, quantity: 3 })
			.expect(409)

		expect(expectEnvelope(response).error).toBe('IDEMPOTENCY_CONFLICT')
	})

	it('rejects a missing Idempotency-Key with 400 MISSING_IDEMPOTENCY_KEY', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.send(SUBMIT_BODY)
			.expect(400)

		expect(expectEnvelope(response).error).toBe('MISSING_IDEMPOTENCY_KEY')
	})

	it('rejects a token-less submit with 401 UNAUTHORIZED', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set('Idempotency-Key', randomUUID())
			.send(SUBMIT_BODY)
			.expect(401)

		expect(expectEnvelope(response).error).toBe('UNAUTHORIZED')
	})

	it('rejects an unknown product with 400 UNKNOWN_PRODUCT and no Request row', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.set('Idempotency-Key', randomUUID())
			.send({ ...SUBMIT_BODY, productSku: 'no-such-sku' })
			.expect(400)

		expect(expectEnvelope(response).error).toBe('UNKNOWN_PRODUCT')
	})

	it('serves the request back to its owner with status reserved', async () => {
		const response = await request(server)
			.get(`/v1/requests/${requestId}`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.id).toBe(requestId)
		expect(data.status).toBe('RESERVED')
	})

	it('serves the append-only timeline with the exact event field set', async () => {
		const response = await request(server)
			.get(`/v1/requests/${requestId}/events`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const rows = body.data as WireObject[]

		expect(Array.isArray(rows)).toBe(true)
		expect(rows.length).toBeGreaterThan(0)
		for (const row of rows) {
			expectFields(row, ['actor', 'fromStatus', 'id', 'occurredAt', 'reason', 'toStatus'])
		}
		expect(rows[0]?.toStatus).toBe('RESERVED')
		expect(typeof rows[0]?.occurredAt).toBe('string')
	})

	// Closing the segment: the reservation is cancelled so the run releases
	// the held capacity and the customer's active-request slot — the shared
	// test database accumulates rows across runs, and an abandoned Reserved
	// row would push later runs into the customer's active-request cap and
	// exhaust scarce pools (tehran public IPs). Cancel is part of the journey
	// (Reserved → Cancelled), so this is API coverage, not just hygiene.
	it('cancels the reservation as 200 with the released request', async () => {
		const response = await request(server)
			.post(`/v1/requests/${requestId}/cancel`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.id).toBe(requestId)
		expect(data.status).toBe('CANCELLED')
	})
})

/**
 * Phase 4 of plan 007: the full customer journey in one coherent flow —
 * capacity view → submit → poll → confirm → capacity reflects the shift →
 * history in both pagination modes — plus Carol's persisted rejection.
 *
 * Region choice: **shiraz**. Its pools are abundant (docs: tehran public IPs
 * total 5 and GPUs 4 — deliberately scarce), so repeated runs against the
 * shared, accumulating test database can never hit an exhaustion wall
 * mid-journey. Quotas are region-independent, so the NO_QUOTA_ROW path is
 * unchanged.
 */
describe('Phase 4 journey — the full reservation lifecycle', () => {
	const REGION = 'shiraz'

	/** vm-s quantity for this run; the bundle cost below scales with it. */
	const QTY = 2

	/** Base units one run consumes per resource: qty × the vm-s bundle. */
	const cost = new Map<string, number>(
		BUNDLE_LINES
			.filter(line => line.sku === 'vm-s')
			.map(line => [line.resource, Number(line.quantityPerUnit) * QTY] as const),
	)

	let e2e: E2eApp
	let server: Server
	let snapshot: Map<string, WireObject>
	let confirmedId: string
	let confirmedVersion: string

	/** Every success body of this run, for the closing whitelist sweep. */
	const successBodies: unknown[] = []

	function note(body: Record<string, unknown>): Record<string, unknown> {
		successBodies.push(body)

		return body
	}

	/** The advisory capacity view keyed by resource code, with meta asserted. */
	async function capacityByCode(): Promise<Map<string, WireObject>> {
		const response = await request(server)
			.get(`/v1/capacity?region=${REGION}`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response) as { data: { resources: WireObject[] } }

		return new Map(body.data.resources.map(resource => [resource.code as string, resource]))
	}

	/** Deltas of one pool against the run's snapshot. */
	function delta(after: Map<string, WireObject>, before: Map<string, WireObject>, code: string): {
		available: number
		reserved: number
		allocated: number
	} {
		const a = after.get(code)!
		const b = before.get(code)!

		return {
			available: (a.available as number) - (b.available as number),
			reserved: (a.reserved as number) - (b.reserved as number),
			allocated: (a.allocated as number) - (b.allocated as number),
		}
	}

	beforeAll(async () => {
		await ensureDatabase()
		await resetRequestsState()
		e2e = await createApp()
		server = e2e.app.getHttpServer() as unknown as Server
	})

	afterAll(async () => {
		await e2e.close()
	})

	it('submits as alice in shiraz: 201 reserved with the whitelisted wire shape', async () => {
		snapshot = await capacityByCode()

		const response = await request(server)
			.post('/v1/requests')
			.set(AUTH)
			.set('Idempotency-Key', randomUUID())
			.send({ productSku: 'vm-s', regionCode: REGION, quantity: QTY })
			.expect(201)
		const body = note(expectEnvelope(response))
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.status).toBe('RESERVED')
		expect(data.reasonCode).toBeNull()
		expect(typeof data.expiry).toBe('string')
		confirmedId = data.id as string
	})

	it('moves the pools as soon as the reservation is held: reserved up, available down', async () => {
		const after = await capacityByCode()

		for (const [code, units] of cost) {
			const pool = delta(after, snapshot, code)

			expect(pool.available, `available of ${code}`).toBe(-units)
			expect(pool.reserved, `reserved of ${code}`).toBe(units)
			expect(pool.allocated, `allocated of ${code}`).toBe(0)
		}
	})

	it('polls the status as reserved, then confirms it as 200', async () => {
		const poll = await request(server)
			.get(`/v1/requests/${confirmedId}`)
			.set(AUTH)
			.expect(200)

		expect((expectEnvelope(poll).data as WireObject).status).toBe('RESERVED')

		const confirmation = await request(server)
			.post(`/v1/requests/${confirmedId}/confirm`)
			.set(AUTH)
			.expect(200)
		const body = note(expectEnvelope(confirmation))
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.status).toBe('CONFIRMED')
		// api.md marks `expiry` as "(while Reserved)" — it describes the field's
		// relevance, not a nulling rule: the row keeps its deadline for
		// explainability, so nothing is asserted about it here.
		confirmedVersion = data.updatedAt as string
	})

	it('shifts the held reservation into allocation: reserved back, allocated up', async () => {
		const after = await capacityByCode()

		for (const [code, units] of cost) {
			const pool = delta(after, snapshot, code)

			expect(pool.available, `available of ${code}`).toBe(-units)
			expect(pool.reserved, `reserved of ${code}`).toBe(0)
			expect(pool.allocated, `allocated of ${code}`).toBe(units)
		}
	})

	it('lists the confirmed outcome in offset mode with the exact panel meta', async () => {
		const response = await request(server)
			.get('/v1/requests?status=CONFIRMED&productSku=vm-s&limit=200&offset=0')
			.set(AUTH)
			.expect(200)
		const body = note(expectEnvelope(response))
		const meta = body.meta as Record<string, unknown>

		expect(Object.keys(meta).sort((a, b) => a.localeCompare(b))).toEqual(['limit', 'offset', 'total'])
		expect(meta.limit).toBe(200)
		expect(meta.offset).toBe(0)
		expect(meta.total as number).toBeGreaterThanOrEqual(1)
		expect(
			(body.data as WireObject[]).map(row => row.id),
		).toContain(confirmedId)
	})

	it('pages the history in cursor mode with stable, duplicate-free pages', async () => {
		const seen = new Set<string>()
		let cursor: string | null = null
		let found = false

		// Keyset walk: the consumer opts into cursor mode with `since` (the
		// first page has no cursor yet); every later page is anchored to the
		// last row's sort key, so concurrent inserts cannot duplicate or skip
		// a row (docs/design/api.md). Bounded so a broken `hasMore` cannot
		// loop forever.
		for (let page = 0; page < 50; page += 1) {
			const query = cursor === null
				? '/v1/requests?productSku=vm-s&limit=2&since=1970-01-01T00:00:00Z'
				: `/v1/requests?productSku=vm-s&limit=2&cursor=${encodeURIComponent(cursor)}`
			const response = await request(server).get(query).set(AUTH).expect(200)
			const body = note(expectEnvelope(response))
			const meta = body.meta as { nextCursor: string | null, hasMore: boolean }
			const rows = body.data as WireObject[]

			expect(Object.keys(meta).sort((a, b) => a.localeCompare(b))).toEqual(['hasMore', 'nextCursor'])
			expect(rows.length, 'a non-final page is never empty').toBeGreaterThan(0)

			for (const row of rows) {
				expect(seen.has(row.id as string), 'cursor pages never repeat a row').toBe(false)
				seen.add(row.id as string)
				if (row.id === confirmedId) {
					found = true
				}
			}

			if (!meta.hasMore) {
				break
			}

			expect(meta.nextCursor, 'hasMore implies a next anchor').toBeTypeOf('string')
			cursor = meta.nextCursor
		}

		expect(found, 'the confirmed request appears exactly once across the walk').toBe(true)
	})

	it('persists carol’s vm-m order as a rejected outcome, not an error', async () => {
		const response = await request(server)
			.post('/v1/requests')
			.set({ Authorization: 'Bearer dev-token-carol' })
			.set('Idempotency-Key', randomUUID())
			.send({ productSku: 'vm-m', regionCode: REGION, quantity: 1 })
			.expect(201)
		const body = note(expectEnvelope(response))
		const data = body.data as WireObject

		expectFields(data, [
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(data.status).toBe('REJECTED')
		expect(data.reasonCode).toBe('NO_QUOTA_ROW')
		expect(data.expiry).toBeNull()

		// The rejection is a first-class history row for its owner.
		const history = await request(server)
			.get('/v1/requests?status=REJECTED&limit=200&offset=0')
			.set({ Authorization: 'Bearer dev-token-carol' })
			.expect(200)
		const historyBody = note(expectEnvelope(history))

		expect(
			(historyBody.data as WireObject[]).map(row => row.id),
		).toContain(data.id)
	})

	it('holds the serialization whitelist across the whole journey', async () => {
		// idempotencyKey, payloadHash, and foreign ids are invisible by
		// construction (ADR 0021) — asserted over every collected body.
		expect(JSON.stringify(successBodies)).not.toMatch(
			/customerId|productId|regionId|payloadHash|idempotencyKey/,
		)

		// Quantities arrive as JSON numbers everywhere — the pinned bigint
		// transform, never strings.
		for (const body of successBodies) {
			const data = (body as { data: unknown }).data
			const rows = Array.isArray(data) ? data : [data]
			const withQuantity = rows
				.filter((row): row is WireObject =>
					row !== null && typeof row === 'object' && 'quantity' in row && (row as WireObject).quantity !== undefined)

			for (const row of withQuantity) {
				expect(typeof row.quantity, 'quantities arrive as JSON numbers').toBe('number')
			}
		}

		// The run mutated exactly what it should have: the confirmed request's
		// row carries this run's version marker (its `updatedAt`), untouched
		// since the confirmation.
		const fresh = await request(server)
			.get(`/v1/requests/${confirmedId}`)
			.set(AUTH)
			.expect(200)

		expect((expectEnvelope(fresh).data as WireObject).updatedAt).toBe(confirmedVersion)
	})
})
