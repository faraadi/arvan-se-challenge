import './support/env'

import { execFileSync } from 'node:child_process'

import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { SchedulerRegistry } from '@nestjs/schedule'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CatalogModule } from '@/app/catalog/catalog.module'
import { reservationsConfig, loggingConfig } from '@/configs'
import { CapacityModule } from '@/app/capacity/capacity.module'
import { RequestsModule } from '@/app/requests/requests.module'
import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { LoggerService } from '@/lib/modules/logger/logger.service'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { ExpiryWorkerModule } from '@/app/expiry-worker/expiry-worker.module'
import { ExpiryWorkerService } from '@/app/expiry-worker/providers/expiry-worker.service'

import { ensureDatabase, TestWorld } from './support/harness'

import type { Capacity, Customer, Product, Region } from '@prisma/client'
import type { RequestView, SubmitInput } from '@/app/requests/types/requests.types'

/** `./support/env` (imported first above) pins `DATABASE_URL` to the test database. */
const TEST_DATABASE_URL = process.env.DATABASE_URL ?? ''

interface WorkerTestContext {
	prisma: PrismaService
	requests: RequestsService
	worker: ExpiryWorkerService
	metrics: MetricsService
	logger: LoggerService
	close: () => Promise<void>
}

interface Scenario {
	region: Region
	customer: Customer
	product: Product
	pool: Capacity
}

interface ScenarioOptions {
	total: bigint
	ceiling: bigint
	maxPerCustomer?: number | null
}

interface StoredRequest {
	id: string
	status: string
}

interface StoredEvent {
	requestId: string
	fromStatus: string | null
	toStatus: string
	actor: string
}

interface ReasonView {
	code: unknown
	status: unknown
}

const SWEEP_LOCK_NAME = 'sweep'

const PREVIOUS_LOG_LEVEL = process.env.LOG_LEVEL

let context: WorkerTestContext
let world: TestWorld

/**
 * Boots the production graph including the worker. The `@Interval` decorator
 * registers the sweep timer during init, so it is removed here to keep the
 * suite isolated; `runCycle()` is driven explicitly below.
 */
async function createWorkerModule(): Promise<WorkerTestContext> {
	const moduleRef = await Test.createTestingModule({
		imports: [
			ConfigModule.forRoot({ isGlobal: true, load: [reservationsConfig, loggingConfig] }),
			PrismaModule,
			LoggerModule,
			MetricsModule,
			CatalogModule,
			CapacityModule,
			ContractsModule,
			RequestsModule,
			ExpiryWorkerModule,
		],
	}).compile()

	await moduleRef.init()

	const scheduler = moduleRef.get(SchedulerRegistry)
	if (scheduler.doesExist('interval', 'sweep')) {
		scheduler.deleteInterval('sweep')
	}

	return {
		prisma: moduleRef.get(PrismaService),
		requests: moduleRef.get(RequestsService),
		worker: moduleRef.get(ExpiryWorkerService),
		metrics: moduleRef.get(MetricsService),
		logger: moduleRef.get(LoggerService),
		close: () => moduleRef.close(),
	}
}

beforeAll(async () => {
	// The worker logs every cycle, so silence pino and assert via a logger spy.
	process.env.LOG_LEVEL = 'silent'

	await ensureDatabase()
	context = await createWorkerModule()
	await setLease(new Date(0))
}, 120_000)

beforeEach(async () => {
	world = new TestWorld(context.prisma)
	await setLease(new Date(0))
})

afterEach(async () => {
	await world.cleanup()
})

afterAll(async () => {
	await setLease(new Date(0))
	await context.close()

	restoreEnv('LOG_LEVEL', PREVIOUS_LOG_LEVEL)
})

function restoreEnv(key: string, value: string | undefined): void {
	if (value === undefined) {
		Reflect.deleteProperty(process.env, key)

		return
	}

	process.env[key] = value
}

/** The lease row is global seed data; tests only ever move its deadline. */
async function setLease(lockedUntil: Date): Promise<void> {
	await context.prisma.workerLock.upsert({
		where: { name: SWEEP_LOCK_NAME },
		create: { name: SWEEP_LOCK_NAME, lockedUntil },
		update: { lockedUntil },
	})
}

/** Reads the lease deadline; the epoch means no cycle holds it. */
async function leaseDeadline(): Promise<Date> {
	const row = await context.prisma.workerLock.findUniqueOrThrow({
		where: { name: SWEEP_LOCK_NAME },
		select: { lockedUntil: true },
	})

	return row.lockedUntil
}

/** One resource, one unit per product unit: the smallest surface for a drain. */
async function scenarioFor(options: ScenarioOptions): Promise<Scenario> {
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

	return { region, customer, product, pool }
}

function submitInput(scenario: Scenario, key: string): SubmitInput {
	return {
		productSku: scenario.product.sku,
		regionCode: scenario.region.code,
		quantity: 1n,
		idempotencyKey: key,
	}
}

/**
 * Releases every task on the same tick so the race is genuine, with no sleeps.
 * The helper mirrors `races.spec.ts`.
 */
async function concurrently<T>(tasks: (() => Promise<T>)[]): Promise<PromiseSettledResult<T>[]> {
	let release: () => void = () => undefined
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const running = tasks.map(task => gate.then(async () => task()))
	release()

	return Promise.allSettled(running)
}

/** The deterministic way to age a Reservation: move its deadline explicitly. */
async function preExpire(requestId: string): Promise<void> {
	await context.prisma.request.update({
		where: { id: requestId },
		data: { expiry: new Date(Date.now() - 60_000) },
	})
}

async function storedRequests(customerId: string): Promise<StoredRequest[]> {
	return context.prisma.request.findMany({
		where: { customerId },
		select: { id: true, status: true },
	})
}

async function storedRequest(requestId: string): Promise<StoredRequest> {
	return context.prisma.request.findUniqueOrThrow({
		where: { id: requestId },
		select: { id: true, status: true },
	})
}

async function storedStatus(requestId: string): Promise<string> {
	return (await storedRequest(requestId)).status
}

async function eventsFor(requestId: string): Promise<StoredEvent[]> {
	return context.prisma.requestEvent.findMany({
		where: { requestId },
		orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
		select: { requestId: true, fromStatus: true, toStatus: true, actor: true },
	})
}

async function eventsOfCustomer(customerId: string): Promise<StoredEvent[]> {
	return context.prisma.requestEvent.findMany({
		where: { request: { customerId } },
		orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
		select: { requestId: true, fromStatus: true, toStatus: true, actor: true },
	})
}

function timelinesByRequest(events: StoredEvent[]): Map<string, StoredEvent[]> {
	const timelines = new Map<string, StoredEvent[]>()

	for (const event of events) {
		const timeline = timelines.get(event.requestId) ?? []
		timeline.push(event)
		timelines.set(event.requestId, timeline)
	}

	return timelines
}

function terminalStatusesByRequest(events: StoredEvent[]): Map<string, string[]> {
	const statuses = new Map<string, string[]>()

	for (const event of events) {
		if (event.toStatus !== 'RESERVED') {
			const list = statuses.get(event.requestId) ?? []
			list.push(event.toStatus)
			statuses.set(event.requestId, list)
		}
	}

	return statuses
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

function countStatus(rows: StoredRequest[], status: string): number {
	return rows.filter(row => row.status === status).length
}

/** Reads one Prometheus series from the registry's text exposition. */
function metricValue(text: string, series: string): number {
	const prefix = `${series} `
	const line = text.split('\n').find(candidate => candidate.startsWith(prefix))

	return line === undefined ? 0 : Number(line.slice(prefix.length))
}

/** Runs the operator-facing drift check against the test database. */
function reconcile(): string {
	// The repository's own package script is trusted input; this is a test check.
	// eslint-disable-next-line sonarjs/no-os-command-from-path
	return execFileSync('pnpm', ['reconcile'], {
		cwd: process.cwd(),
		env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
		encoding: 'utf8',
		// Keep pnpm's own banner out of the suite output; the check is asserted below.
		stdio: ['ignore', 'pipe', 'pipe'],
	})
}

/** The rejection payload is `any` on `PromiseRejectedResult`; narrow it immediately. */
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

describe('expiry backlog drain after downtime', () => {
	it('drains fifty pre-expired reservations with one explainable event each', async () => {
		const fixture = await scenarioFor({ total: 50n, ceiling: 100n })
		const keys = Array.from({ length: 50 }, (_, index) => `backlog-${index}`)

		const submitted = await Promise.all(
			keys.map(key => context.requests.submit(fixture.customer.id, submitInput(fixture, key))),
		)

		expect(submitted.every(result => result.request.status === 'RESERVED')).toBe(true)
		expect(submitted.filter(result => result.replayed)).toEqual([])

		const aged = await context.prisma.request.updateMany({
			where: { customerId: fixture.customer.id },
			data: { expiry: new Date(Date.now() - 60_000) },
		})
		expect(aged.count).toBe(50)

		const before = await context.metrics.getMetrics()
		const outcome = await context.worker.runCycle()
		const after = await context.metrics.getMetrics()

		expect(outcome).toEqual({ result: 'run', expired: 50 })

		const rows = await storedRequests(fixture.customer.id)
		expect(rows).toHaveLength(50)
		expect(countStatus(rows, 'EXPIRED')).toBe(50)
		expect(countStatus(rows, 'RESERVED')).toBe(0)

		// Every request carries exactly its own opening event and one terminal event.
		const events = await eventsOfCustomer(fixture.customer.id)
		expect(events).toHaveLength(100)

		const timelines = timelinesByRequest(events)
		expect(timelines.size).toBe(50)

		for (const [requestId, timeline] of timelines) {
			expect(timeline).toEqual([
				{ requestId, fromStatus: null, toStatus: 'RESERVED', actor: 'CUSTOMER' },
				{ requestId, fromStatus: 'RESERVED', toStatus: 'EXPIRED', actor: 'SYSTEM' },
			])
		}

		// The whole backlog returns its capacity and quota in full.
		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id))
			.toEqual({ allocated: 0n, reserved: 0n })

		// Counters are cumulative across the suite: assert the delta, not the total.
		expect(metricValue(after, 'sweep_expired_total') - metricValue(before, 'sweep_expired_total'))
			.toBe(50)
		expect(
			metricValue(after, 'sweep_cycles_total{result="run"}')
			- metricValue(before, 'sweep_cycles_total{result="run"}'),
		).toBe(1)

		// The real CLI reads the same committed state and finds nothing to fix.
		const output = reconcile()
		expect(output).toContain('Reconciliation OK')
		expect(output).toContain('zero drift')
	}, 120_000)
})

describe('redundant sweep safety', () => {
	it('expires every request once across overlapping and back-to-back cycles', async () => {
		const fixture = await scenarioFor({ total: 20n, ceiling: 40n })
		const keys = Array.from({ length: 20 }, (_, index) => `redundant-${index}`)

		const submitted = await Promise.all(
			keys.map(key => context.requests.submit(fixture.customer.id, submitInput(fixture, key))),
		)
		expect(submitted.every(result => result.request.status === 'RESERVED')).toBe(true)

		const aged = await context.prisma.request.updateMany({
			where: { customerId: fixture.customer.id },
			data: { expiry: new Date(Date.now() - 60_000) },
		})
		expect(aged.count).toBe(20)

		// The lease admits one cycle; the other either skips or finds the work
		// already done, depending on whether it raced the release.
		const overlapping = await Promise.all([
			context.worker.runCycle(),
			context.worker.runCycle(),
		])

		expect(overlapping.reduce((count, outcome) => count + outcome.expired, 0)).toBe(20)

		const results = overlapping.map(outcome => outcome.result)
		expect(results.every(result => ['run', 'skipped'].includes(result))).toBe(true)
		expect(results.includes('run')).toBe(true)

		// A finished cycle hands the lease back: the next cycle runs immediately.
		expect(await leaseDeadline()).toEqual(new Date(0))
		await expect(context.worker.runCycle()).resolves.toEqual({ result: 'run', expired: 0 })

		const rows = await storedRequests(fixture.customer.id)
		expect(rows).toHaveLength(20)
		expect(countStatus(rows, 'EXPIRED')).toBe(20)

		const events = await eventsOfCustomer(fixture.customer.id)
		expect(events).toHaveLength(40)
		expect(events.filter(event => event.toStatus === 'RESERVED')).toHaveLength(20)

		const terminals = terminalStatusesByRequest(events)
		expect(terminals.size).toBe(20)
		for (const statuses of terminals.values()) {
			expect(statuses).toEqual(['EXPIRED'])
		}

		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id))
			.toEqual({ allocated: 0n, reserved: 0n })
	}, 120_000)
})

describe('lease arbitration', () => {
	it('skips while another instance holds the lease and takes over once it expires', async () => {
		const fixture = await scenarioFor({ total: 5n, ceiling: 5n })
		const submitted = await context.requests.submit(
			fixture.customer.id,
			submitInput(fixture, 'lease-arbitration'),
		)
		const requestId = submitted.request.id
		await preExpire(requestId)

		const infoSpy = vi.spyOn(context.logger, 'info')
		await setLease(new Date(Date.now() + 60_000))

		await expect(context.worker.runCycle()).resolves.toEqual({ result: 'skipped', expired: 0 })

		expect(infoSpy.mock.calls.some(([message]) => /lease|skip/i.test(message))).toBe(true)
		expect(await storedStatus(requestId)).toBe('RESERVED')
		expect(await context.prisma.requestEvent.count({
			where: { requestId, toStatus: 'EXPIRED' },
		})).toBe(0)
		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 1n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id))
			.toEqual({ allocated: 0n, reserved: 1n })

		// A dead instance never releases its lease explicitly; time releases it.
		await setLease(new Date(0))
		await expect(context.worker.runCycle()).resolves.toEqual({ result: 'run', expired: 1 })

		expect(await storedStatus(requestId)).toBe('EXPIRED')
		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id))
			.toEqual({ allocated: 0n, reserved: 0n })
	}, 30_000)

	it('recreates a deleted lock row and the sweep proceeds (plan 009, C2)', async () => {
		const fixture = await scenarioFor({ total: 5n, ceiling: 5n })
		const submitted = await context.requests.submit(
			fixture.customer.id,
			submitInput(fixture, 'missing-lock-row'),
		)
		const requestId = submitted.request.id
		await preExpire(requestId)

		await context.prisma.workerLock.delete({ where: { name: SWEEP_LOCK_NAME } })
		expect(await context.prisma.workerLock.findUnique({ where: { name: SWEEP_LOCK_NAME } }))
			.toBeNull()

		await expect(context.worker.runCycle()).resolves.toEqual({ result: 'run', expired: 1 })

		// The upsert re-created the row before the CAS; the cycle ran to its
		// release (which resets the deadline to the epoch).
		expect(await context.prisma.workerLock.findUnique({ where: { name: SWEEP_LOCK_NAME } }))
			.not.toBeNull()
		expect(await storedStatus(requestId)).toBe('EXPIRED')
		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id))
			.toEqual({ allocated: 0n, reserved: 0n })
	}, 30_000)
})

describe('poison row isolation (plan 009, C1)', () => {
	it('skips a candidate whose quota row was removed and drains the rest of the queue', async () => {
		// Two independent scenarios: the poison (its contract row will vanish)
		// and the healthy one (own customer, own quota row, own pool).
		const poison = await scenarioFor({ total: 10n, ceiling: 10n })
		const healthy = await scenarioFor({ total: 10n, ceiling: 10n })

		const first = await context.requests.submit(
			poison.customer.id,
			submitInput(poison, 'poison-first'),
		)
		const second = await context.requests.submit(
			healthy.customer.id,
			submitInput(healthy, 'poison-second'),
		)

		await preExpire(first.request.id)
		await preExpire(second.request.id)

		// The realistic poison: an operator removes the contract row. Requests
		// deliberately have no FK to quotas, so the row vanishes under them.
		await context.prisma.quota.delete({
			where: { customerId_productId: { customerId: poison.customer.id, productId: poison.product.id } },
		})

		const before = await context.metrics.getMetrics()
		const warnSpy = vi.spyOn(context.logger, 'warn')

		await expect(context.worker.runCycle()).resolves.toEqual({ result: 'run', expired: 1 })

		// The healthy candidate expired with its counters returned; the poison
		// one remains Reserved and will re-fail alone next cycle.
		expect(await storedStatus(second.request.id)).toBe('EXPIRED')
		expect(await storedStatus(first.request.id)).toBe('RESERVED')
		expect(await poolOf(healthy.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await poolOf(poison.pool.id)).toEqual({ allocated: 0n, reserved: 1n })
		expect(warnSpy.mock.calls.some(([message]) => /skipped a failing candidate/i.test(message))).toBe(true)

		const after = await context.metrics.getMetrics()
		expect(metricValue(after, 'sweep_poison_total') - metricValue(before, 'sweep_poison_total'))
			.toBe(1)

		// Drift checks still pass — the counters reflect the real state.
		const output = reconcile()
		expect(output).toContain('Reconciliation OK')
		expect(output).toContain('zero drift')
	}, 60_000)
})

describe('confirm versus expiry at the deadline', () => {
	it('settles a pre-expired reservation exactly once when confirm races expiry', async () => {
		const fixture = await scenarioFor({ total: 5n, ceiling: 5n })
		const submitted = await context.requests.submit(
			fixture.customer.id,
			submitInput(fixture, 'deadline-race'),
		)
		const requestId = submitted.request.id
		await preExpire(requestId)

		const outcomes = await concurrently<boolean | RequestView>([
			() => context.requests.confirm(fixture.customer.id, requestId),
			() => context.requests.expireOne(requestId),
		])
		const confirmOutcome = outcomes[0]!
		const expireOutcome = outcomes[1]!

		const row = await storedRequest(requestId)

		// Post-deadline (plan 009, S2): the confirm's lazy expiry runs first and
		// races the explicit expire call on the SAME guarded transition — the
		// row settles EXPIRED deterministically; a CONFIRMED outcome is
		// impossible once the deadline has passed.
		expect(row.status).toBe('EXPIRED')

		const events = await eventsFor(requestId)
		expect(events).toHaveLength(2)
		expect(events[0]).toMatchObject({ fromStatus: null, toStatus: 'RESERVED', actor: 'CUSTOMER' })

		const terminal = events.filter(event => event.toStatus !== 'RESERVED')
		expect(terminal).toHaveLength(1)
		expect(terminal[0]!.toStatus).toBe(row.status)

		// Exactly one expiry attempt transitioned the row; the other is a
		// guarded no-op. Which one won is immaterial — exactly-once is the
		// invariant the single terminal event pins.
		expect(expireOutcome).toMatchObject({ status: 'fulfilled' })
		expect(typeof (expireOutcome as PromiseFulfilledResult<boolean>).value).toBe('boolean')
		expect(confirmOutcome.status).toBe('rejected')

		const confirmReason = confirmOutcome.status === 'rejected'
			? reasonView(confirmOutcome.reason)
			: { code: undefined, status: undefined }

		expect(confirmReason).toEqual({ code: 'TERMINAL_STATE_CONFLICT', status: 'EXPIRED' })

		// The expiry released everything; nothing is held in any form.
		expect(await poolOf(fixture.pool.id)).toEqual({ allocated: 0n, reserved: 0n })
		expect(await quotaOf(fixture.customer.id, fixture.product.id)).toEqual({ allocated: 0n, reserved: 0n })
	}, 30_000)
})
