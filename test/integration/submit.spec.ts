import './support/env'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createRequestsModule, ensureDatabase, TestWorld } from './support/harness'

import type { RequestsTestContext } from './support/harness'
import type { Capacity, Customer, Product, Region, Resource } from '@prisma/client'
import type { SubmitInput, SubmitResult } from '@/app/requests/types/requests.types'

const DEFAULT_TTL_MS = 900_000

const TOLERANCE_MS = 10_000

interface Scenario {
	region: Region
	customer: Customer
	product: Product
	cpu: Resource
	memory: Resource
	cpuPool: Capacity
	memoryPool: Capacity
}

interface ScenarioOptions {
	ceiling?: bigint
	maxPerCustomer?: number | null
	increment?: bigint
	maxPerRequest?: bigint
	active?: boolean
	offering?: boolean
	quota?: boolean
	cpuTotal?: bigint
	memoryTotal?: bigint
	cpuPerUnit?: bigint
	memoryPerUnit?: bigint
}

let context: RequestsTestContext
let world: TestWorld

beforeAll(async () => {
	await ensureDatabase()
	context = await createRequestsModule()
})

beforeEach(() => {
	world = new TestWorld(context.prisma)
})

afterEach(async () => {
	await world.cleanup()
})

afterAll(async () => {
	await context.close()
})

/**
 * Two-resource product with overridable sales and contract rules. Every row is
 * world-owned, so cleanup never touches seed data.
 */
async function scenarioFor(options: ScenarioOptions = {}): Promise<Scenario> {
	const region = await world.region()
	const cpu = await world.resource('millicore')
	const memory = await world.resource('mib')
	const product = await world.product({
		active: options.active ?? true,
		increment: options.increment ?? 1n,
		maxPerRequest: options.maxPerRequest ?? 1000n,
	})
	await world.bundle(product.id, [
		{ resourceId: cpu.id, quantityPerUnit: options.cpuPerUnit ?? 2000n },
		{ resourceId: memory.id, quantityPerUnit: options.memoryPerUnit ?? 4096n },
	])
	if (options.offering ?? true) {
		await world.offering(product.id, region.id)
	}
	const cpuPool = await world.capacity(cpu.id, region.id, options.cpuTotal ?? 100_000n)
	const memoryPool = await world.capacity(memory.id, region.id, options.memoryTotal ?? 1_000_000n)
	const customer = await world.customer()
	if (options.quota ?? true) {
		await world.quota(customer.id, product.id, {
			ceiling: options.ceiling ?? 100n,
			maxPerCustomer: options.maxPerCustomer ?? null,
		})
	}

	return { region, customer, product, cpu, memory, cpuPool, memoryPool }
}

/** Two-resource product: 2000 millicores + 4096 MiB per unit. */
async function twoResourceScenario(ceiling = 100n): Promise<Scenario> {
	return scenarioFor({ ceiling })
}

function submitInput(scenario: Scenario, overrides: Partial<SubmitInput> = {}): SubmitInput {
	return {
		productSku: scenario.product.sku,
		regionCode: scenario.region.code,
		quantity: 2n,
		idempotencyKey: 'key-1',
		...overrides,
	}
}

async function quotaOf(customerId: string, productId: string): Promise<{ allocated: bigint, reserved: bigint }> {
	return context.prisma.quota.findUniqueOrThrow({
		where: { customerId_productId: { customerId, productId } },
		select: { allocated: true, reserved: true },
	})
}

async function poolsOf(poolIds: string[]): Promise<Map<string, { allocated: bigint, reserved: bigint }>> {
	const rows = await context.prisma.capacity.findMany({
		where: { id: { in: poolIds } },
		select: { id: true, allocated: true, reserved: true },
	})

	return new Map(rows.map(row => [row.id, { allocated: row.allocated, reserved: row.reserved }]))
}

async function requestByKey(
	customerId: string,
	idempotencyKey: string,
): Promise<{ id: string, status: string, reasonCode: string | null, expiry: Date | null } | null> {
	return context.prisma.request.findUnique({
		where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
		select: { id: true, status: true, reasonCode: true, expiry: true },
	})
}

async function eventsFor(
	requestId: string,
): Promise<{ actor: string, fromStatus: string | null, reason: string | null, toStatus: string }[]> {
	return context.prisma.requestEvent.findMany({
		where: { requestId },
		orderBy: { occurredAt: 'asc' },
		select: { actor: true, fromStatus: true, reason: true, toStatus: true },
	})
}

/** Asserts the persisted Rejected outcome shared by every gate failure. */
async function expectPersistedRejection(result: SubmitResult, reasonCode: string): Promise<void> {
	expect(result.replayed).toBe(false)
	expect(result.request.status).toBe('REJECTED')
	expect(result.request.reasonCode).toBe(reasonCode)
	expect(result.request.expiry).toBeNull()

	expect(await context.prisma.requestResource.count({ where: { requestId: result.request.id } }))
		.toBe(0)
	expect(await eventsFor(result.request.id)).toEqual([
		{ actor: 'CUSTOMER', fromStatus: null, reason: reasonCode, toStatus: 'REJECTED' },
	])
}

async function expectNoCountersHeld(scenario: Scenario): Promise<void> {
	expect(await quotaOf(scenario.customer.id, scenario.product.id))
		.toEqual({ allocated: 0n, reserved: 0n })

	const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
	expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 0n })
	expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 0n })
}

/** Releases every task on the same tick so the race is genuine, with no sleeps. */
async function concurrently<T>(tasks: (() => Promise<T>)[]): Promise<PromiseSettledResult<T>[]> {
	let release: () => void = () => undefined
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const running = tasks.map(task => gate.then(async () => task()))
	release()

	return Promise.allSettled(running)
}

describe('submit', () => {
	it('creates a Reserved request with snapshot rows, shifted counters, and one event', async () => {
		const scenario = await twoResourceScenario()
		const before = Date.now()

		const { request, replayed } = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario),
		)

		const after = Date.now()

		expect(replayed).toBe(false)
		expect(request.status).toBe('RESERVED')
		expect(request.productSku).toBe(scenario.product.sku)
		expect(request.regionCode).toBe(scenario.region.code)
		expect(request.quantity).toBe(2n)
		expect(request.reasonCode).toBeNull()
		expect(request.expiry).not.toBeNull()
		expect(request.expiry!.getTime()).toBeGreaterThanOrEqual(before + DEFAULT_TTL_MS - TOLERANCE_MS)
		expect(request.expiry!.getTime()).toBeLessThanOrEqual(after + DEFAULT_TTL_MS + TOLERANCE_MS)

		const snapshot = await context.prisma.requestResource.findMany({
			where: { requestId: request.id },
			select: { resourceId: true, quantity: true },
		})

		expect(snapshot).toHaveLength(2)
		const snapshotByResource = new Map(snapshot.map(row => [row.resourceId, row.quantity]))
		expect(snapshotByResource.get(scenario.cpu.id)).toBe(4000n)
		expect(snapshotByResource.get(scenario.memory.id)).toBe(8192n)

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 4000n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 8192n })

		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })

		expect(await eventsFor(request.id)).toEqual([
			{ actor: 'CUSTOMER', fromStatus: null, reason: null, toStatus: 'RESERVED' },
		])
	})

	it('replays the same key and payload without touching capacity, quota, or events', async () => {
		const scenario = await twoResourceScenario()

		const first = await context.service.submit(scenario.customer.id, submitInput(scenario))
		const second = await context.service.submit(scenario.customer.id, submitInput(scenario))

		expect(second.replayed).toBe(true)
		expect(second.request.id).toBe(first.request.id)
		expect(second.request.status).toBe('RESERVED')
		expect(second.request.expiry!.getTime()).toBe(first.request.expiry!.getTime())

		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 4000n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 8192n })

		expect(await context.prisma.requestResource.count({ where: { requestId: first.request.id } }))
			.toBe(2)
		expect(await context.prisma.requestEvent.count({ where: { requestId: first.request.id } }))
			.toBe(1)
	})

	it('shortens the expiry for a smaller TTL and ignores a TTL above the default', async () => {
		const scenario = await twoResourceScenario()
		const shortBefore = Date.now()

		const short = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-short', quantity: 1n, reservationTtlSeconds: 60 }),
		)

		const shortAfter = Date.now()
		expect(short.request.expiry!.getTime())
			.toBeGreaterThanOrEqual(shortBefore + 60_000 - TOLERANCE_MS)
		expect(short.request.expiry!.getTime())
			.toBeLessThanOrEqual(shortAfter + 60_000 + TOLERANCE_MS)

		const longBefore = Date.now()

		const long = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-long', quantity: 1n, reservationTtlSeconds: 5000 }),
		)

		const longAfter = Date.now()
		expect(long.request.expiry!.getTime())
			.toBeGreaterThanOrEqual(longBefore + DEFAULT_TTL_MS - TOLERANCE_MS)
		expect(long.request.expiry!.getTime())
			.toBeLessThanOrEqual(longAfter + DEFAULT_TTL_MS + TOLERANCE_MS)
	})
})

describe('submit rejections', () => {
	it('persists PRODUCT_INACTIVE and consumes the key', async () => {
		const scenario = await scenarioFor({ active: false })
		const input = submitInput(scenario)

		const result = await context.service.submit(scenario.customer.id, input)

		await expectPersistedRejection(result, 'PRODUCT_INACTIVE')
		await expectNoCountersHeld(scenario)

		const row = await requestByKey(scenario.customer.id, input.idempotencyKey)
		expect(row).toMatchObject({
			id: result.request.id,
			status: 'REJECTED',
			reasonCode: 'PRODUCT_INACTIVE',
			expiry: null,
		})

		const replay = await context.service.submit(scenario.customer.id, input)
		expect(replay.replayed).toBe(true)
		expect(replay.request.id).toBe(result.request.id)
		expect(replay.request.status).toBe('REJECTED')
		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
	})

	it('persists NOT_OFFERED_IN_REGION', async () => {
		const scenario = await scenarioFor({ offering: false })

		const result = await context.service.submit(scenario.customer.id, submitInput(scenario))

		expect(result.request.reasonCode).toBe('NOT_OFFERED_IN_REGION')
		await expectPersistedRejection(result, 'NOT_OFFERED_IN_REGION')
		await expectNoCountersHeld(scenario)
	})

	it('persists CAPACITY_POOL_MISSING when a bundle resource has no pool', async () => {
		const region = await world.region()
		const cpu = await world.resource('millicore')
		const memory = await world.resource('mib')
		const product = await world.product()
		await world.bundle(product.id, [
			{ resourceId: cpu.id, quantityPerUnit: 2000n },
			{ resourceId: memory.id, quantityPerUnit: 4096n },
		])
		await world.offering(product.id, region.id)
		const cpuPool = await world.capacity(cpu.id, region.id, 100_000n)
		const customer = await world.customer()
		await world.quota(customer.id, product.id, { ceiling: 100n })

		const result = await context.service.submit(customer.id, {
			productSku: product.sku,
			regionCode: region.code,
			quantity: 2n,
			idempotencyKey: 'key-pool-missing',
		})

		await expectPersistedRejection(result, 'CAPACITY_POOL_MISSING')
		expect(await quotaOf(customer.id, product.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect((await poolsOf([cpuPool.id])).get(cpuPool.id))
			.toEqual({ allocated: 0n, reserved: 0n })
		expect(await context.prisma.capacity.count({
			where: { resourceId: memory.id, regionId: region.id },
		})).toBe(0)
	})

	it('persists QUANTITY_NOT_MULTIPLE', async () => {
		const scenario = await scenarioFor({ increment: 4n })

		const result = await context.service.submit(scenario.customer.id, submitInput(scenario))

		expect(result.request.reasonCode).toBe('QUANTITY_NOT_MULTIPLE')
		await expectPersistedRejection(result, 'QUANTITY_NOT_MULTIPLE')
		await expectNoCountersHeld(scenario)
	})

	it('persists EXCEEDS_MAX_PER_REQUEST', async () => {
		const scenario = await scenarioFor({ maxPerRequest: 2n })

		const result = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { quantity: 3n }),
		)

		expect(result.request.reasonCode).toBe('EXCEEDS_MAX_PER_REQUEST')
		await expectPersistedRejection(result, 'EXCEEDS_MAX_PER_REQUEST')
		await expectNoCountersHeld(scenario)
	})

	it('persists NO_QUOTA_ROW when the customer has no contract for the product', async () => {
		const scenario = await scenarioFor({ quota: false })

		const result = await context.service.submit(scenario.customer.id, submitInput(scenario))

		await expectPersistedRejection(result, 'NO_QUOTA_ROW')
		expect(await context.prisma.quota.count({
			where: { customerId: scenario.customer.id, productId: scenario.product.id },
		})).toBe(0)

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 0n })
	})

	it('persists ACTIVE_REQUEST_CAP_REACHED without disturbing the first reservation', async () => {
		const scenario = await scenarioFor({ maxPerCustomer: 1 })

		const first = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-first' }),
		)
		expect(first.request.status).toBe('RESERVED')

		const second = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-second' }),
		)

		await expectPersistedRejection(second, 'ACTIVE_REQUEST_CAP_REACHED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 4000n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 8192n })
		expect(await requestByKey(scenario.customer.id, 'key-first'))
			.toMatchObject({ status: 'RESERVED' })
	})

	it('persists QUOTA_CEILING_EXCEEDED', async () => {
		const scenario = await scenarioFor({ ceiling: 2n })

		const result = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { quantity: 3n }),
		)

		expect(result.request.reasonCode).toBe('QUOTA_CEILING_EXCEEDED')
		await expectPersistedRejection(result, 'QUOTA_CEILING_EXCEEDED')
		await expectNoCountersHeld(scenario)
	})

	it('persists INSUFFICIENT_CAPACITY when the capacity CHECK rejects the increment', async () => {
		const scenario = await scenarioFor({ cpuTotal: 1n, cpuPerUnit: 1n })

		const result = await context.service.submit(scenario.customer.id, submitInput(scenario))

		expect(result.request.reasonCode).toBe('INSUFFICIENT_CAPACITY')
		await expectPersistedRejection(result, 'INSUFFICIENT_CAPACITY')
		await expectNoCountersHeld(scenario)
	})

	describe('gate order', () => {
		it('reports PRODUCT_INACTIVE before an oversized quantity', async () => {
			const scenario = await scenarioFor({ active: false, maxPerRequest: 2n })

			const result = await context.service.submit(
				scenario.customer.id,
				submitInput(scenario, { quantity: 3n }),
			)

			expect(result.request.reasonCode).toBe('PRODUCT_INACTIVE')
			await expectPersistedRejection(result, 'PRODUCT_INACTIVE')
			await expectNoCountersHeld(scenario)
		})

		it('reports QUOTA_CEILING_EXCEEDED before exhausted capacity', async () => {
			const scenario = await scenarioFor({ ceiling: 2n, cpuTotal: 0n, cpuPerUnit: 1n })

			const result = await context.service.submit(
				scenario.customer.id,
				submitInput(scenario, { quantity: 3n }),
			)

			expect(result.request.reasonCode).toBe('QUOTA_CEILING_EXCEEDED')
			await expectPersistedRejection(result, 'QUOTA_CEILING_EXCEEDED')
			await expectNoCountersHeld(scenario)
		})
	})

	it('replays a rejected request without rewriting it', async () => {
		const scenario = await scenarioFor({ active: false })
		const input = submitInput(scenario, { idempotencyKey: 'key-replay-rejection' })

		const first = await context.service.submit(scenario.customer.id, input)
		const second = await context.service.submit(scenario.customer.id, input)

		await expectPersistedRejection(first, 'PRODUCT_INACTIVE')
		expect(second.replayed).toBe(true)
		expect(second.request.id).toBe(first.request.id)
		expect(second.request.status).toBe('REJECTED')
		expect(second.request.reasonCode).toBe('PRODUCT_INACTIVE')
		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
		expect(await context.prisma.requestEvent.count({ where: { requestId: first.request.id } }))
			.toBe(1)
	})

	it('reports IDEMPOTENCY_CONFLICT when the same key carries different terms', async () => {
		const scenario = await scenarioFor()

		const first = await context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-conflict', quantity: 2n }),
		)
		expect(first.request.status).toBe('RESERVED')

		await expect(context.service.submit(
			scenario.customer.id,
			submitInput(scenario, { idempotencyKey: 'key-conflict', quantity: 3n }),
		)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })

		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })
	})

	it('rolls back every increment when the second bundle resource is exhausted', async () => {
		const region = await world.region()
		const left = await world.resource('unit')
		const right = await world.resource('unit')
		// Canonical order is by resource id; give the *second* pool no capacity.
		const first = left.id < right.id ? left : right
		const second = first === left ? right : left
		const product = await world.product()
		await world.bundle(product.id, [
			{ resourceId: second.id, quantityPerUnit: 1n },
			{ resourceId: first.id, quantityPerUnit: 1n },
		])
		await world.offering(product.id, region.id)
		const firstPool = await world.capacity(first.id, region.id, 100n)
		const secondPool = await world.capacity(second.id, region.id, 0n)
		const customer = await world.customer()
		await world.quota(customer.id, product.id, { ceiling: 10n })

		const result = await context.service.submit(customer.id, {
			productSku: product.sku,
			regionCode: region.code,
			quantity: 2n,
			idempotencyKey: 'key-rollback',
		})

		await expectPersistedRejection(result, 'INSUFFICIENT_CAPACITY')
		expect(await quotaOf(customer.id, product.id)).toEqual({ allocated: 0n, reserved: 0n })

		const pools = await poolsOf([firstPool.id, secondPool.id])
		expect(pools.get(firstPool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(pools.get(secondPool.id)).toEqual({ allocated: 0n, reserved: 0n })

		const row = await requestByKey(customer.id, 'key-rollback')
		expect(row).toMatchObject({
			id: result.request.id,
			status: 'REJECTED',
			reasonCode: 'INSUFFICIENT_CAPACITY',
			expiry: null,
		})
		expect(await eventsFor(result.request.id)).toEqual([
			{
				actor: 'CUSTOMER',
				fromStatus: null,
				reason: 'INSUFFICIENT_CAPACITY',
				toStatus: 'REJECTED',
			},
		])
	})
})

describe('concurrent identical submits', () => {
	it('resolves ten submits on one key and one payload into one reservation', async () => {
		const scenario = await scenarioFor()
		const input = submitInput(scenario, { idempotencyKey: 'key-same' })

		const results = await concurrently(
			Array.from({ length: 10 }, () => () => context.service.submit(scenario.customer.id, input)),
		)

		expect(results.every(result => result.status === 'fulfilled')).toBe(true)

		const fulfilled = results.filter(
			(result): result is PromiseFulfilledResult<SubmitResult> => result.status === 'fulfilled',
		)
		const ids = new Set(fulfilled.map(result => result.value.request.id))

		expect(ids.size).toBe(1)
		expect(fulfilled.filter(result => !result.value.replayed)).toHaveLength(1)

		const [requestId] = [...ids]
		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
		expect(await context.prisma.requestResource.count({ where: { requestId } })).toBe(2)
		expect(await context.prisma.requestEvent.count({ where: { requestId } })).toBe(1)

		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 4000n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 8192n })
	})

	it('lets one payload win when ten submits on one key carry different terms', async () => {
		const scenario = await scenarioFor()

		const results = await concurrently(
			Array.from({ length: 10 }, (_, index) => () => context.service.submit(
				scenario.customer.id,
				submitInput(scenario, {
					idempotencyKey: 'key-different',
					quantity: BigInt(index + 1),
				}),
			)),
		)

		const fulfilled = results.filter(
			(result): result is PromiseFulfilledResult<SubmitResult> => result.status === 'fulfilled',
		)
		const rejected = results.filter(
			(result): result is PromiseRejectedResult => result.status === 'rejected',
		)

		expect(fulfilled).toHaveLength(1)
		expect(rejected).toHaveLength(9)
		for (const outcome of rejected) {
			expect(outcome.reason).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
		}

		expect(await context.prisma.request.count({ where: { customerId: scenario.customer.id } }))
			.toBe(1)
		expect(await requestByKey(scenario.customer.id, 'key-different'))
			.toMatchObject({ id: fulfilled[0]!.value.request.id })
	})
})
