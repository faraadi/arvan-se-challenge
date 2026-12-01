import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { BUNDLE_LINES } from '../../prisma/seed/data/bundles'
import { ensureDatabase } from '../integration/support/harness'

import { expectEnvelope } from './support/assert'
import { createApp, type E2eApp } from './support/app'

import type { Server } from 'node:http'

const AUTH = { Authorization: 'Bearer dev-token-alice' }

const SEEDED_REGION = 'tehran'

const SEEDED_PRODUCT_COUNT = 5

type WireObject = Record<string, unknown>

/** Field-set whitelist assertion per ADR 0021: exactly these keys, sorted. */
function expectFields(row: WireObject, keys: string[]): void {
	expect(Object.keys(row).sort((a, b) => a.localeCompare(b))).toEqual(
		[...keys].sort((a, b) => a.localeCompare(b)),
	)
}

/**
 * Phase 1 of plan 007: the three read endpoints under `/v1`. The envelope
 * shape is asserted on EVERY response; success bodies are asserted against
 * their response DTOs' exact field sets (the serialization whitelist,
 * ADR 0021). Runs against the real test database, migrated and seeded by
 * `ensureDatabase` — the seeded dev token belongs to Alice.
 */
describe('Phase 1 reads — /v1/regions, /v1/products, /v1/capacity', () => {
	let e2e: E2eApp
	let server: Server

	beforeAll(async () => {
		await ensureDatabase()
		e2e = await createApp()
		server = e2e.app.getHttpServer() as unknown as Server
	})

	afterAll(async () => {
		await e2e.close()
	})

	it('rejects a token-less GET /v1/regions with a 401 envelope', async () => {
		const response = await request(server).get('/v1/regions').expect(401)
		const body = expectEnvelope(response)

		expect(body.error).toBe('UNAUTHORIZED')
	})

	it('serves GET /v1/regions with the exact RegionResponseDto field set', async () => {
		const response = await request(server)
			.get('/v1/regions')
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as WireObject[]

		expect(Array.isArray(data)).toBe(true)
		expect(data.length).toBeGreaterThan(0)
		for (const region of data) {
			expectFields(region, ['id', 'code', 'name'])
		}

		expect(body.meta).toEqual({})
	})

	it('serves GET /v1/products?region=tehran with exact field sets and JSON-number quantities', async () => {
		const response = await request(server)
			.get(`/v1/products?region=${SEEDED_REGION}`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as WireObject[]

		expect(Array.isArray(data)).toBe(true)
		expect(data).toHaveLength(SEEDED_PRODUCT_COUNT)
		for (const product of data) {
			expectFields(product, [
				'id',
				'sku',
				'name',
				'isActive',
				'increment',
				'maxPerRequest',
				'resources',
			])
			expect(typeof product.increment).toBe('number')
			expect(typeof product.maxPerRequest).toBe('number')
			expect(Array.isArray(product.resources)).toBe(true)
			for (const line of product.resources as WireObject[]) {
				expectFields(line, ['resourceId', 'quantityPerUnit'])
				expect(typeof line.quantityPerUnit).toBe('number')
			}
		}

		// The catalog carries every seeded product for the region, so the full
		// list length equals the page at the default offset pagination.
		expect(body.meta).toEqual({ limit: 50, offset: 0, total: SEEDED_PRODUCT_COUNT })
	})

	it('applies limit/offset in memory and reports total over the FULL list', async () => {
		const response = await request(server)
			.get(`/v1/products?region=${SEEDED_REGION}&limit=2&offset=1`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as WireObject[]

		expect(data).toHaveLength(2)
		expect(body.meta).toEqual({ limit: 2, offset: 1, total: SEEDED_PRODUCT_COUNT })
	})

	it('rejects a missing region with 400 INVALID_QUERY and an unknown one with UNKNOWN_REGION', async () => {
		const missing = await request(server).get('/v1/products').set(AUTH).expect(400)
		expect(expectEnvelope(missing).error).toBe('INVALID_QUERY')

		const unknown = await request(server)
			.get('/v1/products?region=nowhere')
			.set(AUTH)
			.expect(400)
		expect(expectEnvelope(unknown).error).toBe('UNKNOWN_REGION')

		const capacityUnknown = await request(server)
			.get('/v1/capacity?region=nowhere')
			.set(AUTH)
			.expect(400)
		expect(expectEnvelope(capacityUnknown).error).toBe('UNKNOWN_REGION')
	})

	it('serves GET /v1/capacity?region=tehran with exact field sets and JSON-number counters', async () => {
		const response = await request(server)
			.get(`/v1/capacity?region=${SEEDED_REGION}`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as { resources: WireObject[], products: WireObject[] }

		expect(Array.isArray(data.resources)).toBe(true)
		expect(Array.isArray(data.products)).toBe(true)
		for (const resource of data.resources) {
			expectFields(resource, [
				'resourceId',
				'code',
				'name',
				'baseUnit',
				'total',
				'reserved',
				'allocated',
				'available',
			])
			for (const counter of ['total', 'reserved', 'allocated', 'available']) {
				expect(typeof resource[counter]).toBe('number')
			}
		}
		for (const product of data.products) {
			expectFields(product, ['productId', 'sku', 'name', 'maxOrderableUnits'])
			expect(typeof product.maxOrderableUnits).toBe('number')
		}
	})

	it('derives maxOrderableUnits as floor(min over bundle lines of available ÷ quantityPerUnit)', async () => {
		const response = await request(server)
			.get(`/v1/capacity?region=${SEEDED_REGION}`)
			.set(AUTH)
			.expect(200)
		const body = expectEnvelope(response)
		const data = body.data as { resources: WireObject[], products: WireObject[] }

		const availableByResource = new Map<string, number>()
		for (const resource of data.resources) {
			// The bundle lines name resources by code, the wire line carries both.
			availableByResource.set(resource.code as string, resource.available as number)
		}

		const vmS = data.products.find(product => product.sku === 'vm-s')
		expect(vmS).toBeDefined()

		// The actual arithmetic, over the seeded vm-s bundle and the pool
		// numbers from this very response — BigInt division truncates, which is
		// the floor the derived view promises (ADR 0015).
		let expected = Infinity
		for (const line of BUNDLE_LINES.filter(bundleLine => bundleLine.sku === 'vm-s')) {
			const available = availableByResource.get(line.resource)
			expect(available, `pool for ${line.resource} must be in the view`).toBeDefined()
			expected = Math.min(expected, Number(
				BigInt(available!) / line.quantityPerUnit,
			))
		}

		expect(vmS!.maxOrderableUnits).toBe(expected)
	})
})
