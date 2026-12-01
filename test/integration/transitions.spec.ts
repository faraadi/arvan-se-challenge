import './support/env'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { decodeCursor } from '@/lib/utils/cursor'

import { createRequestsModule, ensureDatabase, TestWorld } from './support/harness'

import type { RequestsTestContext } from './support/harness'
import type { Capacity, Customer, Product, Region, Resource } from '@prisma/client'
import type {
	RequestFilters,
	RequestListPagination,
	RequestListResult,
	SubmitInput,
} from '@/app/requests/types/requests.types'

interface Scenario {
	region: Region
	customer: Customer
	product: Product
	cpu: Resource
	memory: Resource
	cpuPool: Capacity
	memoryPool: Capacity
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

/** Two-resource product: 2000 millicores + 4096 MiB per unit. */
async function scenarioFor(): Promise<Scenario> {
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
	const memoryPool = await world.capacity(memory.id, region.id, 1_000_000n)
	const customer = await world.customer()
	await world.quota(customer.id, product.id, { ceiling: 100n })

	return { region, customer, product, cpu, memory, cpuPool, memoryPool }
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

async function submitReserved(
	scenario: Scenario,
	idempotencyKey: string,
): Promise<{ id: string, status: string }> {
	const { request } = await context.service.submit(
		scenario.customer.id,
		submitInput(scenario, { idempotencyKey }),
	)

	return request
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

async function expectNoCapacityHeld(scenario: Scenario): Promise<void> {
	expect(await quotaOf(scenario.customer.id, scenario.product.id))
		.toEqual({ allocated: 0n, reserved: 0n })

	const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
	expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 0n, reserved: 0n })
	expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 0n, reserved: 0n })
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

async function storedStatus(requestId: string): Promise<string> {
	const row = await context.prisma.request.findUniqueOrThrow({
		where: { id: requestId },
		select: { status: true },
	})

	return row.status
}

/** The deterministic way to age a Reservation: move its deadline explicitly. */
async function preExpire(requestId: string): Promise<void> {
	await context.prisma.request.update({
		where: { id: requestId },
		data: { expiry: new Date(Date.now() - 60_000) },
	})
}

async function list(
	customerId: string,
	filters: RequestFilters,
	pagination: RequestListPagination,
): Promise<RequestListResult> {
	return context.service.list(customerId, filters, pagination)
}

function expectPublicView(view: object): void {
	expect(view).not.toHaveProperty('customerId')
	expect(view).not.toHaveProperty('productId')
	expect(view).not.toHaveProperty('regionId')
	expect(view).not.toHaveProperty('payloadHash')
	expect(view).not.toHaveProperty('idempotencyKey')
}

/** Deterministic comparison for id sets, independent of database order. */
function sortedIds(ids: string[]): string[] {
	return ids.toSorted((left, right) => left.localeCompare(right))
}

describe('confirm', () => {
	it('moves the reservation into allocated capacity and quota with one event', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-confirm')

		const confirmed = await context.service.confirm(scenario.customer.id, request.id)

		expect(confirmed.status).toBe('CONFIRMED')
		expect(confirmed.id).toBe(request.id)
		expectPublicView(confirmed)

		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 2n, reserved: 0n })

		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 4000n, reserved: 0n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 8192n, reserved: 0n })

		expect(await eventsFor(request.id)).toEqual([
			{ actor: 'CUSTOMER', fromStatus: null, reason: null, toStatus: 'RESERVED' },
			{ actor: 'CUSTOMER', fromStatus: 'RESERVED', reason: null, toStatus: 'CONFIRMED' },
		])
	})

	it('rejects a repeat without a second effect', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-confirm-twice')
		await context.service.confirm(scenario.customer.id, request.id)

		await expect(context.service.confirm(scenario.customer.id, request.id)).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'CONFIRMED' },
		})

		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 2n, reserved: 0n })
		const pools = await poolsOf([scenario.cpuPool.id, scenario.memoryPool.id])
		expect(pools.get(scenario.cpuPool.id)).toEqual({ allocated: 4000n, reserved: 0n })
		expect(pools.get(scenario.memoryPool.id)).toEqual({ allocated: 8192n, reserved: 0n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(2)
	})
})

describe('post-deadline actions (plan 009, S2)', () => {
	/** Direct-create: status RESERVED with a past deadline, no sweep running. */
	async function insertStaleReserved(scenario: Scenario, key: string): Promise<string> {
		const request = await submitReserved(scenario, key)

		await context.prisma.request.update({
			where: { id: request.id },
			data: { expiry: new Date(Date.now() - 60_000) },
		})

		return request.id
	}

	it('expires a deadline-passed reservation before confirm: 409 with EXPIRED in data, counters released', async () => {
		const scenario = await scenarioFor()
		const requestId = await insertStaleReserved(scenario, 'key-stale-confirm')

		await expect(context.service.confirm(scenario.customer.id, requestId)).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'EXPIRED' },
		})

		expect(await context.prisma.request.findUniqueOrThrow({
			where: { id: requestId },
			select: { status: true },
		})).toEqual({ status: 'EXPIRED' })
		await expectNoCapacityHeld(scenario)
	})

	it('does the same for cancel', async () => {
		const scenario = await scenarioFor()
		const requestId = await insertStaleReserved(scenario, 'key-stale-cancel')

		await expect(context.service.cancel(scenario.customer.id, requestId)).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'EXPIRED' },
		})

		expect(await context.prisma.request.findUniqueOrThrow({
			where: { id: requestId },
			select: { status: true },
		})).toEqual({ status: 'EXPIRED' })
		await expectNoCapacityHeld(scenario)
	})
})

describe('cancel', () => {
	it('returns both counters to zero with one event', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-cancel')

		const cancelled = await context.service.cancel(scenario.customer.id, request.id)

		expect(cancelled.status).toBe('CANCELLED')
		expectPublicView(cancelled)
		await expectNoCapacityHeld(scenario)

		expect(await eventsFor(request.id)).toEqual([
			{ actor: 'CUSTOMER', fromStatus: null, reason: null, toStatus: 'RESERVED' },
			{ actor: 'CUSTOMER', fromStatus: 'RESERVED', reason: null, toStatus: 'CANCELLED' },
		])
	})

	it('cannot cancel a confirmed request, and cannot confirm a cancelled one', async () => {
		const scenario = await scenarioFor()
		const first = await submitReserved(scenario, 'key-cancel-after-confirm')
		await context.service.confirm(scenario.customer.id, first.id)

		await expect(context.service.cancel(scenario.customer.id, first.id)).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'CONFIRMED' },
		})

		const second = await submitReserved(scenario, 'key-confirm-after-cancel')
		await context.service.cancel(scenario.customer.id, second.id)

		await expect(context.service.confirm(scenario.customer.id, second.id)).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'CANCELLED' },
		})

		expect(await storedStatus(first.id)).toBe('CONFIRMED')
		expect(await storedStatus(second.id)).toBe('CANCELLED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 2n, reserved: 0n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: first.id } })).toBe(2)
		expect(await context.prisma.requestEvent.count({ where: { requestId: second.id } })).toBe(2)
	})
})

describe('ownership', () => {
	it('hides a foreign request behind NOT_FOUND and leaves it untouched', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-owned')
		const stranger = await world.customer()

		await expect(context.service.confirm(stranger.id, request.id)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.cancel(stranger.id, request.id)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.get(stranger.id, request.id)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.events(stranger.id, request.id)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})

		expect(await storedStatus(request.id)).toBe('RESERVED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(1)
	})

	it('reports NOT_FOUND for unknown ids', async () => {
		const scenario = await scenarioFor()
		const missing = '00000000-0000-7000-8000-000000000000'

		await expect(context.service.confirm(scenario.customer.id, missing)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.cancel(scenario.customer.id, missing)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.get(scenario.customer.id, missing)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		await expect(context.service.events(scenario.customer.id, missing)).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
		expect(await context.service.expireOne(missing)).toBe(false)
	})
})

describe('expireOne', () => {
	it('expires a pre-expired reservation as SYSTEM and releases it', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-expire')
		await preExpire(request.id)

		await expect(context.service.expireOne(request.id)).resolves.toBe(true)

		expect(await storedStatus(request.id)).toBe('EXPIRED')
		await expectNoCapacityHeld(scenario)
		expect(await eventsFor(request.id)).toEqual([
			{ actor: 'CUSTOMER', fromStatus: null, reason: null, toStatus: 'RESERVED' },
			{ actor: 'SYSTEM', fromStatus: 'RESERVED', reason: null, toStatus: 'EXPIRED' },
		])
	})

	it('never expires a live reservation', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-live')

		await expect(context.service.expireOne(request.id)).resolves.toBe(false)

		expect(await storedStatus(request.id)).toBe('RESERVED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(1)
	})

	it('never expires a terminal request', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-terminal')
		await context.service.confirm(scenario.customer.id, request.id)

		await expect(context.service.expireOne(request.id)).resolves.toBe(false)

		expect(await storedStatus(request.id)).toBe('CONFIRMED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 2n, reserved: 0n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(2)
	})

	it('wins exactly once when called twice', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-twice')
		await preExpire(request.id)

		await expect(context.service.expireOne(request.id)).resolves.toBe(true)
		await expect(context.service.expireOne(request.id)).resolves.toBe(false)

		await expectNoCapacityHeld(scenario)
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(2)
	})
})

describe('lazy expiry on read', () => {
	it('expires a stale reservation before returning it', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-lazy')
		await preExpire(request.id)

		const view = await context.service.get(scenario.customer.id, request.id)

		expect(view.status).toBe('EXPIRED')
		expectPublicView(view)
		await expectNoCapacityHeld(scenario)
		expect(await eventsFor(request.id)).toEqual([
			{ actor: 'CUSTOMER', fromStatus: null, reason: null, toStatus: 'RESERVED' },
			{ actor: 'SYSTEM', fromStatus: 'RESERVED', reason: null, toStatus: 'EXPIRED' },
		])
	})

	it('does not mutate a live reservation', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-live-read')

		const view = await context.service.get(scenario.customer.id, request.id)

		expect(view.status).toBe('RESERVED')
		expect(await quotaOf(scenario.customer.id, scenario.product.id))
			.toEqual({ allocated: 0n, reserved: 2n })
		expect(await context.prisma.requestEvent.count({ where: { requestId: request.id } })).toBe(1)
	})
})

describe('events', () => {
	it('returns the ordered timeline of an owned request', async () => {
		const scenario = await scenarioFor()
		const request = await submitReserved(scenario, 'key-timeline')
		await context.service.confirm(scenario.customer.id, request.id)

		const timeline = await context.service.events(scenario.customer.id, request.id)

		expect(timeline).toHaveLength(2)
		expect(timeline.map(event => event.toStatus)).toEqual(['RESERVED', 'CONFIRMED'])
		expect(timeline[1]).toMatchObject({
			fromStatus: 'RESERVED',
			toStatus: 'CONFIRMED',
			actor: 'CUSTOMER',
			reason: null,
		})
	})
})

describe('list', () => {
	it('scopes, filters, and pages the customer history in both modes', async () => {
		const scenario = await scenarioFor()
		const confirmed = await submitReserved(scenario, 'list-confirmed')
		const cancelled = await submitReserved(scenario, 'list-cancelled')
		const reserved = await submitReserved(scenario, 'list-reserved')
		await context.service.confirm(scenario.customer.id, confirmed.id)
		await context.service.cancel(scenario.customer.id, cancelled.id)

		const otherProduct = await world.product()
		await world.bundle(otherProduct.id, [
			{ resourceId: scenario.cpu.id, quantityPerUnit: 1000n },
		])
		await world.offering(otherProduct.id, scenario.region.id)
		await world.quota(scenario.customer.id, otherProduct.id, { ceiling: 10n })
		const other = await context.service.submit(scenario.customer.id, {
			productSku: otherProduct.sku,
			regionCode: scenario.region.code,
			quantity: 1n,
			idempotencyKey: 'list-other-product',
		})

		const stranger = await world.customer()
		await world.quota(stranger.id, scenario.product.id, { ceiling: 100n })
		await context.service.submit(stranger.id, submitInput(scenario, { idempotencyKey: 'list-stranger' }))

		const ownIds = sortedIds([confirmed.id, cancelled.id, reserved.id, other.request.id])

		const all = await list(scenario.customer.id, {}, { mode: 'offset', offset: 0, limit: 10 })

		expect(all.page).toEqual({ mode: 'offset', limit: 10, offset: 0, total: 4 })
		expect(sortedIds(all.items.map(item => item.id))).toEqual(ownIds)
		for (const item of all.items) {
			expectPublicView(item)
		}

		const byConfirmed = await list(
			scenario.customer.id,
			{ status: 'CONFIRMED' },
			{ mode: 'offset', offset: 0, limit: 10 },
		)
		expect(byConfirmed.items.map(item => item.id)).toEqual([confirmed.id])

		const byCancelled = await list(
			scenario.customer.id,
			{ status: 'CANCELLED' },
			{ mode: 'offset', offset: 0, limit: 10 },
		)
		expect(byCancelled.items.map(item => item.id)).toEqual([cancelled.id])

		const byProduct = await list(
			scenario.customer.id,
			{ productSku: scenario.product.sku },
			{ mode: 'offset', offset: 0, limit: 10 },
		)
		expect(byProduct.page).toMatchObject({ total: 3 })
		expect(sortedIds(byProduct.items.map(item => item.id)))
			.toEqual(sortedIds([confirmed.id, cancelled.id, reserved.id]))

		const byOtherProduct = await list(
			scenario.customer.id,
			{ productSku: otherProduct.sku },
			{ mode: 'offset', offset: 0, limit: 10 },
		)
		expect(byOtherProduct.items.map(item => item.id)).toEqual([other.request.id])

		const firstHalf = await list(scenario.customer.id, {}, { mode: 'offset', offset: 0, limit: 2 })
		const secondHalf = await list(scenario.customer.id, {}, { mode: 'offset', offset: 2, limit: 2 })
		expect(firstHalf.items).toHaveLength(2)
		expect(secondHalf.items).toHaveLength(2)
		expect(firstHalf.items.map(item => item.id))
			.toEqual(all.items.slice(0, 2).map(item => item.id))
		expect(sortedIds([...firstHalf.items, ...secondHalf.items].map(item => item.id))).toEqual(ownIds)

		const firstPage = await list(scenario.customer.id, {}, { mode: 'cursor', limit: 2 })
		expect(firstPage.page.mode).toBe('cursor')
		const nextCursor = firstPage.page.mode === 'cursor' ? firstPage.page.nextCursor : null
		expect(firstPage.page).toMatchObject({ hasMore: true })
		expect(nextCursor).not.toBeNull()

		const secondPage = await list(
			scenario.customer.id,
			{},
			{ mode: 'cursor', cursor: decodeCursor(nextCursor!), limit: 2 },
		)
		expect(secondPage.page).toEqual({ mode: 'cursor', hasMore: false, nextCursor: null })

		const pagedIds = [...firstPage.items, ...secondPage.items].map(item => item.id)
		expect(pagedIds).toHaveLength(4)
		expect(new Set(pagedIds).size).toBe(4)
		expect(sortedIds(pagedIds)).toEqual(ownIds)
		for (const item of [...firstPage.items, ...secondPage.items]) {
			expectPublicView(item)
		}
	})
})
