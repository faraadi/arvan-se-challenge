import './support/env'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createRequestsModule, ensureDatabase, TestWorld } from './support/harness'

import type { RequestsTestContext } from './support/harness'
import type { Capacity, Customer, Product, Region, Resource } from '@prisma/client'
import type { RequestView, SubmitInput, SubmitResult } from '@/app/requests/types/requests.types'

interface PoolScenario {
	region: Region
	customer: Customer
	product: Product
	resource: Resource
	pool: Capacity
}

interface PoolScenarioOptions {
	total: bigint
	ceiling: bigint
	maxPerCustomer?: number | null
}

interface OverlappingScenario {
	region: Region
	customer: Customer
	shared: Resource
	privateA: Resource
	privateB: Resource
	productA: Product
	productB: Product
	sharedPool: Capacity
	privateAPool: Capacity
	privateBPool: Capacity
}

interface StoredRequest {
	id: string
	status: string
	reasonCode: string | null
	quantity: bigint
	idempotencyKey: string
}

interface StoredEvent {
	requestId: string
	fromStatus: string | null
	toStatus: string
	reason: string | null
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

/** One resource, one unit per product unit: the smallest surface for a counter race. */
async function poolScenario(options: PoolScenarioOptions): Promise<PoolScenario> {
	const region = await world.region()
	const resource = await world.resource()
	const product = await world.product()
	await world.bundle(product.id, [{ resourceId: resource.id, quantityPerUnit: 1n }])
	await world.offering(product.id, region.id)
	const pool = await world.capacity(resource.id, region.id, options.total)
	const customer = await world.customer()
	await world.quota(customer.id, product.id, {
		ceiling: options.ceiling,
		maxPerCustomer: options.maxPerCustomer ?? null,
	})

	return { region, customer, product, resource, pool }
}

/**
 * Two products whose bundles overlap on one shared resource, each with its own
 * private resource — the shape that can deadlock when lock order is not total.
 */
async function overlappingScenario(): Promise<OverlappingScenario> {
	const region = await world.region()
	const shared = await world.resource('unit')
	const privateA = await world.resource('unit')
	const privateB = await world.resource('unit')
	const productA = await world.product()
	const productB = await world.product()
	await world.bundle(productA.id, [
		{ resourceId: shared.id, quantityPerUnit: 1n },
		{ resourceId: privateA.id, quantityPerUnit: 1n },
	])
	await world.bundle(productB.id, [
		{ resourceId: shared.id, quantityPerUnit: 1n },
		{ resourceId: privateB.id, quantityPerUnit: 1n },
	])
	await world.offering(productA.id, region.id)
	await world.offering(productB.id, region.id)
	const sharedPool = await world.capacity(shared.id, region.id, 20n)
	const privateAPool = await world.capacity(privateA.id, region.id, 10n)
	const privateBPool = await world.capacity(privateB.id, region.id, 10n)
	const customer = await world.customer()
	await world.quota(customer.id, productA.id, { ceiling: 100n })
	await world.quota(customer.id, productB.id, { ceiling: 100n })

	return {
		region,
		customer,
		shared,
		privateA,
		privateB,
		productA,
		productB,
		sharedPool,
		privateAPool,
		privateBPool,
	}
}

function submitInput(scenario: PoolScenario, key: string, quantity = 1n): SubmitInput {
	return {
		productSku: scenario.product.sku,
		regionCode: scenario.region.code,
		quantity,
		idempotencyKey: key,
	}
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

function resultsOf(outcomes: PromiseSettledResult<SubmitResult>[]): SubmitResult[] {
	return outcomes
		.filter((outcome): outcome is PromiseFulfilledResult<SubmitResult> => outcome.status === 'fulfilled')
		.map(outcome => outcome.value)
}

function rejectionsOf(outcomes: PromiseSettledResult<unknown>[]): PromiseRejectedResult[] {
	return outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
}

/** The rejection payload is `any` on `PromiseRejectedResult`; narrow it immediately. */
function rejectionReasons(outcomes: PromiseSettledResult<unknown>[]): unknown[] {
	return rejectionsOf(outcomes).map((outcome): unknown => outcome.reason)
}

interface ReasonView {
	code: unknown
	status: unknown
}

function reasonView(reason: unknown): ReasonView {
	if (typeof reason !== 'object' || reason === null) {
		return { code: undefined, status: undefined }
	}

	const error = reason as { code?: unknown, data?: unknown }
	const data = typeof error.data === 'object' && error.data !== null
		? error.data as { status?: unknown }
		: {}

	return { code: error.code, status: data.status }
}

async function quotaOf(
	customerId: string,
	productId: string,
): Promise<{ allocated: bigint, reserved: bigint }> {
	return context.prisma.quota.findUniqueOrThrow({
		where: { customerId_productId: { customerId, productId } },
		select: { allocated: true, reserved: true },
	})
}

async function poolOf(poolId: string): Promise<{ allocated: bigint, reserved: bigint }> {
	return context.prisma.capacity.findUniqueOrThrow({
		where: { id: poolId },
		select: { allocated: true, reserved: true },
	})
}

async function storedRequests(customerId: string): Promise<StoredRequest[]> {
	return context.prisma.request.findMany({
		where: { customerId },
		select: {
			id: true,
			status: true,
			reasonCode: true,
			quantity: true,
			idempotencyKey: true,
		},
	})
}

async function storedRequest(requestId: string): Promise<StoredRequest> {
	return context.prisma.request.findUniqueOrThrow({
		where: { id: requestId },
		select: {
			id: true,
			status: true,
			reasonCode: true,
			quantity: true,
			idempotencyKey: true,
		},
	})
}

async function eventsFor(requestId: string): Promise<StoredEvent[]> {
	return context.prisma.requestEvent.findMany({
		where: { requestId },
		orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
		select: { requestId: true, fromStatus: true, toStatus: true, reason: true },
	})
}

async function snapshotFor(requestId: string): Promise<Map<string, bigint>> {
	const rows = await context.prisma.requestResource.findMany({
		where: { requestId },
		select: { resourceId: true, quantity: true },
	})

	return new Map(rows.map(row => [row.resourceId, row.quantity]))
}

/** The deterministic way to age a Reservation: move its deadline explicitly. */
async function preExpire(requestId: string): Promise<void> {
	await context.prisma.request.update({
		where: { id: requestId },
		data: { expiry: new Date(Date.now() - 60_000) },
	})
}

/** Outcome counts by persisted status, for the race assertions. */
function countStatus(rows: StoredRequest[], status: string): number {
	return rows.filter(row => row.status === status).length
}

function countReason(rows: StoredRequest[], reasonCode: string): number {
	return rows.filter(row => row.reasonCode === reasonCode).length
}

describe('last-unit race', () => {
	it('lets exactly one of fifty concurrent submits take the only unit', async () => {
		const scenario = await poolScenario({ total: 1n, ceiling: 1_000n })
		const keys = Array.from({ length: 50 }, (_, index) => `last-unit-${index}`)

		const outcomes = await concurrently(
			keys.map(key => () => context.service.submit(scenario.customer.id, submitInput(scenario, key))),
		)

		// A gate outcome is a persisted Rejected result, never a thrown error.
		expect(rejectionReasons(outcomes)).toEqual([])
		const results = resultsOf(outcomes)
		expect(results).toHaveLength(50)

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(50)

		const reserved = rows.filter(row => row.status === 'RESERVED')
		const rejected = rows.filter(row => row.status === 'REJECTED')

		expect(reserved).toHaveLength(1)
		expect(rejected).toHaveLength(49)
		expect(countStatus(rows, 'RESERVED')).toBe(1)
		expect(countStatus(rows, 'REJECTED')).toBe(49)
		expect(countReason(rows, 'INSUFFICIENT_CAPACITY')).toBe(49)
		expect(rows.filter(row => !['RESERVED', 'REJECTED'].includes(row.status))).toEqual([])

		// The returned views agree with the stored rows, one row per key.
		const rowsById = new Map(rows.map(row => [row.id, row]))
		expect(rowsById.size).toBe(50)
		expect(new Set(rows.map(row => row.idempotencyKey)).size).toBe(50)
		for (const result of results) {
			expect(rowsById.get(result.request.id)?.status).toBe(result.request.status)
		}

		// Final counters: the winning unit is held exactly once and nothing else moved.
		expect(await poolOf(scenario.pool.id)).toEqual({ allocated: 0n, reserved: 1n })
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 1n })

		const reservedRow = reserved[0]!

		expect(await context.prisma.requestResource.count({ where: { requestId: reservedRow.id } }))
			.toBe(1)
		expect(await context.prisma.requestResource.count({
			where: { requestId: { in: rejected.map(row => row.id) } },
		})).toBe(0)

		expect(await eventsFor(reservedRow.id)).toEqual([
			{ requestId: reservedRow.id, fromStatus: null, toStatus: 'RESERVED', reason: null },
		])

		const rejectedIds = rejected.map(row => row.id)
		const rejectedEvents = await context.prisma.requestEvent.findMany({
			where: { requestId: { in: rejectedIds } },
			select: { requestId: true, fromStatus: true, toStatus: true, reason: true },
		})

		expect(rejectedEvents).toHaveLength(49)
		expect(new Set(rejectedEvents.map(event => event.requestId)).size).toBe(49)
		for (const event of rejectedEvents) {
			expect(event).toMatchObject({ fromStatus: null, toStatus: 'REJECTED', reason: 'INSUFFICIENT_CAPACITY' })
		}
	})

	it('arbitrates the last unit across customers that share no contract row', async () => {
		// Distinct customers remove the quota-row serialization, so the capacity
		// increments race directly and the pool CHECK alone decides the winner.
		const region = await world.region()
		const resource = await world.resource()
		const product = await world.product()
		await world.bundle(product.id, [{ resourceId: resource.id, quantityPerUnit: 1n }])
		await world.offering(product.id, region.id)
		const pool = await world.capacity(resource.id, region.id, 1n)

		const customers = await Promise.all(Array.from({ length: 10 }, () => world.customer()))
		for (const customer of customers) {
			await world.quota(customer.id, product.id, { ceiling: 1_000n })
		}

		const outcomes = await concurrently(customers.map(customer => () => context.service.submit(
			customer.id,
			{
				productSku: product.sku,
				regionCode: region.code,
				quantity: 1n,
				idempotencyKey: 'last-unit-shared-pool',
			},
		)))

		expect(rejectionReasons(outcomes)).toEqual([])

		const rows = await context.prisma.request.findMany({
			where: { customerId: { in: customers.map(customer => customer.id) } },
			select: {
				id: true,
				status: true,
				reasonCode: true,
				quantity: true,
				idempotencyKey: true,
				customerId: true,
			},
		})

		expect(rows).toHaveLength(10)
		expect(countStatus(rows, 'RESERVED')).toBe(1)
		expect(countStatus(rows, 'REJECTED')).toBe(9)
		expect(countReason(rows, 'INSUFFICIENT_CAPACITY')).toBe(9)
		expect(new Set(rows.map(row => row.customerId)).size).toBe(10)

		expect(await poolOf(pool.id)).toEqual({ allocated: 0n, reserved: 1n })

		const quotas = await context.prisma.quota.findMany({
			where: { customerId: { in: customers.map(customer => customer.id) } },
			select: { allocated: true, reserved: true },
		})
		expect(quotas).toHaveLength(10)
		expect(quotas.reduce((sum, quota) => sum + quota.reserved, 0n)).toBe(1n)
		expect(quotas.reduce((sum, quota) => sum + quota.allocated, 0n)).toBe(0n)

		const winner = rows.find(row => row.status === 'RESERVED')!
		expect(await context.prisma.requestResource.count({ where: { requestId: winner.id } })).toBe(1)
		expect(await eventsFor(winner.id)).toHaveLength(1)

		const rejectedIds = rows.filter(row => row.status === 'REJECTED').map(row => row.id)
		expect(await context.prisma.requestResource.count({
			where: { requestId: { in: rejectedIds } },
		})).toBe(0)

		const rejectedEvents = await context.prisma.requestEvent.findMany({
			where: { requestId: { in: rejectedIds } },
			select: { requestId: true, toStatus: true, reason: true },
		})
		expect(rejectedEvents).toHaveLength(9)
		expect(new Set(rejectedEvents.map(event => event.requestId)).size).toBe(9)
		expect(rejectedEvents.every(event => (
			event.toStatus === 'REJECTED' && event.reason === 'INSUFFICIENT_CAPACITY'
		))).toBe(true)
	})
})

describe('quota-ceiling race', () => {
	it('never lets concurrent submits push usage past the ceiling', async () => {
		const scenario = await poolScenario({ total: 1_000n, ceiling: 5n })
		const keys = Array.from({ length: 20 }, (_, index) => `ceiling-${index}`)

		const outcomes = await concurrently(
			keys.map(key => () => context.service.submit(scenario.customer.id, submitInput(scenario, key))),
		)

		expect(rejectionReasons(outcomes)).toEqual([])

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(20)
		expect(countStatus(rows, 'RESERVED')).toBe(5)
		expect(countStatus(rows, 'REJECTED')).toBe(15)
		expect(countReason(rows, 'QUOTA_CEILING_EXCEEDED')).toBe(15)

		const quota = await quotaOf(scenario.customer.id, scenario.product.id)
		expect(quota).toEqual({ allocated: 0n, reserved: 5n })
		expect(quota.reserved).toBeLessThanOrEqual(5n)
		expect(await poolOf(scenario.pool.id)).toEqual({ allocated: 0n, reserved: 5n })
	})
})

describe('maxPerCustomer race', () => {
	it('never lets concurrent submits exceed the active-request cap', async () => {
		const scenario = await poolScenario({ total: 1_000n, ceiling: 1_000n, maxPerCustomer: 3 })
		const keys = Array.from({ length: 10 }, (_, index) => `cap-${index}`)

		const outcomes = await concurrently(
			keys.map(key => () => context.service.submit(scenario.customer.id, submitInput(scenario, key))),
		)

		expect(rejectionReasons(outcomes)).toEqual([])

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(10)
		expect(countStatus(rows, 'RESERVED')).toBe(3)
		expect(countStatus(rows, 'REJECTED')).toBe(7)
		expect(countReason(rows, 'ACTIVE_REQUEST_CAP_REACHED')).toBe(7)
		expect(countStatus(rows, 'CONFIRMED')).toBe(0)

		expect(await context.prisma.request.count({
			where: {
				customerId: scenario.customer.id,
				status: { in: ['RESERVED', 'CONFIRMED'] },
			},
		})).toBe(3)
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 3n })
		expect(await poolOf(scenario.pool.id)).toEqual({ allocated: 0n, reserved: 3n })
	})
})

describe('overlapping bundles', () => {
	it('reserves twenty overlapping requests without a deadlock or a partial hold', async () => {
		const scenario = await overlappingScenario()

		const tasks = Array.from({ length: 20 }, (_, index) => {
			const product = index % 2 === 0 ? scenario.productA : scenario.productB

			return () => context.service.submit(scenario.customer.id, {
				productSku: product.sku,
				regionCode: scenario.region.code,
				quantity: 1n,
				idempotencyKey: `overlap-${index}`,
			})
		})

		const outcomes = await concurrently(tasks)

		expect(rejectionReasons(outcomes)).toEqual([])
		expect(resultsOf(outcomes)).toHaveLength(20)

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(20)
		expect(countStatus(rows, 'RESERVED')).toBe(20)
		expect(countStatus(rows, 'REJECTED')).toBe(0)

		expect(await poolOf(scenario.sharedPool.id)).toEqual({ allocated: 0n, reserved: 20n })
		expect(await poolOf(scenario.privateAPool.id)).toEqual({ allocated: 0n, reserved: 10n })
		expect(await poolOf(scenario.privateBPool.id)).toEqual({ allocated: 0n, reserved: 10n })
		expect(await quotaOf(scenario.customer.id, scenario.productA.id))
			.toEqual({ allocated: 0n, reserved: 10n })
		expect(await quotaOf(scenario.customer.id, scenario.productB.id))
			.toEqual({ allocated: 0n, reserved: 10n })

		const snapshots = await context.prisma.requestResource.findMany({
			where: { requestId: { in: rows.map(row => row.id) } },
			select: { requestId: true, resourceId: true, quantity: true },
		})
		expect(snapshots).toHaveLength(40)

		const productIds = await context.prisma.request.findMany({
			where: { customerId: scenario.customer.id },
			select: { id: true, productId: true },
		})
		const productByRequest = new Map(productIds.map(row => [row.id, row.productId]))

		for (const row of rows) {
			const lines = snapshots.filter(line => line.requestId === row.id)
			expect(lines).toHaveLength(2)

			const byResource = new Map(lines.map(line => [line.resourceId, line.quantity]))
			const privateResource = productByRequest.get(row.id) === scenario.productA.id
				? scenario.privateA
				: scenario.privateB

			expect(byResource.get(scenario.shared.id)).toBe(1n)
			expect(byResource.get(privateResource.id)).toBe(1n)
			expect(byResource.size).toBe(2)
		}
	})
})

describe('same idempotency key race', () => {
	it('resolves ten concurrent submits on one key and payload into one reservation', async () => {
		const scenario = await poolScenario({ total: 10n, ceiling: 10n })
		const input = submitInput(scenario, 'race-same-key')

		const outcomes = await concurrently(
			Array.from({ length: 10 }, () => () => context.service.submit(scenario.customer.id, input)),
		)

		expect(rejectionReasons(outcomes)).toEqual([])
		const results = resultsOf(outcomes)
		expect(results).toHaveLength(10)

		const ids = new Set(results.map(result => result.request.id))
		expect(ids.size).toBe(1)
		expect(results.filter(result => !result.replayed)).toHaveLength(1)
		expect(results.filter(result => result.replayed)).toHaveLength(9)

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(1)

		const [requestId] = [...ids]
		expect(requestId).toBe(rows[0]!.id)
		expect(await context.prisma.requestResource.count({ where: { requestId } })).toBe(1)
		expect(await context.prisma.requestEvent.count({ where: { requestId } })).toBe(1)
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 1n })
		expect(await poolOf(scenario.pool.id)).toEqual({ allocated: 0n, reserved: 1n })
	})

	it('lets one payload win and reports the other payloads as conflicts', async () => {
		const scenario = await poolScenario({ total: 100n, ceiling: 100n })
		const quantities = [1n, 2n]

		const outcomes = await concurrently(
			Array.from({ length: 10 }, (_, index) => () => context.service.submit(
				scenario.customer.id,
				submitInput(scenario, 'race-conflict-key', quantities[index % quantities.length]!),
			)),
		)

		const fulfilled = resultsOf(outcomes)
		const conflicts = rejectionsOf(outcomes)

		expect(fulfilled).toHaveLength(5)
		expect(conflicts).toHaveLength(5)
		for (const conflict of conflicts) {
			expect(conflict.reason).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
		}

		expect(new Set(fulfilled.map(result => result.request.id)).size).toBe(1)
		expect(fulfilled.filter(result => !result.replayed)).toHaveLength(1)

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(1)

		const row = rows[0]!
		expect(row.status).toBe('RESERVED')
		for (const result of fulfilled) {
			expect(result.request.id).toBe(row.id)
			expect(result.request.quantity).toBe(row.quantity)
		}

		// Nothing but the winner's terms ever reached the counters.
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: row.quantity })
		expect(await poolOf(scenario.pool.id))
			.toEqual({ allocated: 0n, reserved: row.quantity })
		expect(await snapshotFor(row.id)).toEqual(new Map([[scenario.resource.id, row.quantity]]))
		expect(await eventsFor(row.id)).toEqual([
			{ requestId: row.id, fromStatus: null, toStatus: 'RESERVED', reason: null },
		])
	})
})

describe('confirm versus expiry at the deadline', () => {
	it('settles three pre-expired reservations exactly once each', async () => {
		const scenario = await poolScenario({ total: 10n, ceiling: 10n })
		const quantity = 2n
		const keys = ['deadline-a', 'deadline-b', 'deadline-c']

		const submitted = await concurrently(
			keys.map(key => () => context.service.submit(
				scenario.customer.id,
				submitInput(scenario, key, quantity),
			)),
		)
		expect(rejectionReasons(submitted)).toEqual([])
		const ids = resultsOf(submitted).map(result => result.request.id)
		expect(new Set(ids).size).toBe(3)

		await Promise.all(ids.map(id => preExpire(id)))

		const races: { id: string, kind: 'confirm' | 'expire' }[] = ids.flatMap(id => [
			{ id, kind: 'confirm' as const },
			{ id, kind: 'expire' as const },
		])

		const outcomes = await concurrently<boolean | RequestView>(races.map(race => (): Promise<boolean | RequestView> => (
			race.kind === 'confirm'
				? context.service.confirm(scenario.customer.id, race.id)
				: context.service.expireOne(race.id)
		)))

		expect(rejectionReasons(outcomes).filter(reason => reasonView(reason).code !== 'TERMINAL_STATE_CONFLICT'))
			.toEqual([])

		let confirmed = 0

		for (const id of ids) {
			const row = await storedRequest(id)
			const confirmIndex = races.findIndex(race => race.id === id && race.kind === 'confirm')
			const expireIndex = races.findIndex(race => race.id === id && race.kind === 'expire')
			const confirmOutcome = outcomes[confirmIndex]!
			const expireOutcome = outcomes[expireIndex]!

			// Exactly one of the pair settled the row; its counterpart failed.
			expect(['CONFIRMED', 'EXPIRED']).toContain(row.status)

			const events = await eventsFor(id)
			expect(events).toHaveLength(2)
			expect(events[0]).toMatchObject({ fromStatus: null, toStatus: 'RESERVED', reason: null })

			const terminal = events.filter(event => event.toStatus !== 'RESERVED')
			expect(terminal).toHaveLength(1)
			expect(terminal[0]!.toStatus).toBe(row.status)

			// Post-deadline (plan 009, S2): the confirm's lazy expiry and the
			// explicit expire call race the SAME guarded transition — exactly
			// one wins (one terminal event, asserted above). The explicit call
			// returns true only when IT performed the expiry; when the
			// confirm's lazy attempt won, it is a no-op (false).
			expect(expireOutcome).toMatchObject({ status: 'fulfilled' })
			// Either boolean is legal (the explicit call won the expiry, or the
			// confirm's lazy attempt did) — the exactly-once guarantee is the
			// single terminal event asserted above.
			expect(['true', 'false']).toContain(String((expireOutcome as PromiseFulfilledResult<boolean>).value))

			const observedConfirm = confirmOutcome.status === 'fulfilled'
				? { outcome: 'fulfilled', ...reasonView(undefined) }
				: { outcome: 'rejected', ...reasonView(confirmOutcome.reason) }
			const expectedConfirm = row.status === 'CONFIRMED'
				? { outcome: 'fulfilled', code: undefined, status: undefined }
				: { outcome: 'rejected', code: 'TERMINAL_STATE_CONFLICT', status: 'EXPIRED' }

			expect(observedConfirm).toEqual(expectedConfirm)

			if (row.status === 'CONFIRMED') {
				confirmed += 1
			}
		}

		// Counters shift once per request: the confirmed ones hold allocated usage,
		// every expired one released everything, and nothing is still reserved.
		const expectedAllocated = BigInt(confirmed) * quantity
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: expectedAllocated, reserved: 0n })
		expect(await poolOf(scenario.pool.id))
			.toEqual({ allocated: expectedAllocated, reserved: 0n })
	})
})

describe('churn sanity', () => {
	it('leaves no request with two terminal events and keeps counters reconcilable', async () => {
		const scenario = await poolScenario({ total: 10n, ceiling: 10n })
		const keys = Array.from({ length: 10 }, (_, index) => `churn-${index}`)

		const submitted = await concurrently(
			keys.map(key => () => context.service.submit(scenario.customer.id, submitInput(scenario, key))),
		)
		expect(rejectionReasons(submitted)).toEqual([])
		const ids = resultsOf(submitted).map(result => result.request.id)
		expect(new Set(ids).size).toBe(10)

		await Promise.all(ids.slice(6, 8).map(id => preExpire(id)))

		const actions: (() => Promise<unknown>)[] = [
			...ids.slice(0, 4).map(id => () => context.service.confirm(scenario.customer.id, id)),
			...ids.slice(4, 6).map(id => () => context.service.cancel(scenario.customer.id, id)),
			...ids.slice(6, 8).map(id => () => context.service.expireOne(id)),
		]

		const outcomes = await concurrently(actions)
		expect(rejectionReasons(outcomes)).toEqual([])

		const rows = await storedRequests(scenario.customer.id)
		expect(rows).toHaveLength(10)
		expect(countStatus(rows, 'CONFIRMED')).toBe(4)
		expect(countStatus(rows, 'CANCELLED')).toBe(2)
		expect(countStatus(rows, 'EXPIRED')).toBe(2)
		expect(countStatus(rows, 'RESERVED')).toBe(2)

		const events = await context.prisma.requestEvent.findMany({
			where: { request: { customerId: scenario.customer.id } },
			select: { requestId: true, toStatus: true },
		})
		const terminalEvents = events.filter(event => event.toStatus !== 'RESERVED')

		const terminalByRequest = new Map<string, string[]>()
		for (const event of terminalEvents) {
			const list = terminalByRequest.get(event.requestId) ?? []
			list.push(event.toStatus)
			terminalByRequest.set(event.requestId, list)
		}

		expect([...terminalByRequest.values()].every(statuses => statuses.length === 1)).toBe(true)
		expect(terminalByRequest.size).toBe(8)

		for (const row of rows) {
			const own = terminalByRequest.get(row.id) ?? []
			const expectedTerminal = row.status === 'RESERVED' ? [] : [row.status]

			expect(own).toEqual(expectedTerminal)
			expect(await eventsFor(row.id)).toHaveLength(1 + expectedTerminal.length)
		}

		// Every Reserved request's snapshot equals its pool contribution: the
		// counters are the sums over Request facts, not independently maintained state.
		const snapshots = await context.prisma.requestResource.findMany({
			where: { request: { customerId: scenario.customer.id } },
			select: { requestId: true, resourceId: true, quantity: true },
		})
		const snapshotByRequest = new Map(snapshots.map(row => [row.requestId, row]))
		expect(snapshots).toHaveLength(10)

		let reservedTotal = 0n
		let allocatedTotal = 0n
		for (const row of rows) {
			const snapshot = snapshotByRequest.get(row.id)
			expect(snapshot?.resourceId).toBe(scenario.resource.id)
			expect(snapshot?.quantity).toBe(row.quantity)

			if (row.status === 'RESERVED') {
				reservedTotal += row.quantity
			}
			if (row.status === 'CONFIRMED') {
				allocatedTotal += row.quantity
			}
		}

		expect(reservedTotal).toBe(2n)
		expect(allocatedTotal).toBe(4n)
		expect(await poolOf(scenario.pool.id))
			.toEqual({ allocated: allocatedTotal, reserved: reservedTotal })
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: allocatedTotal, reserved: reservedTotal })
	})
})
