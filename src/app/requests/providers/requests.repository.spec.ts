import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { encodeCursor } from '@/lib/utils/cursor'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'

import type { Prisma } from '@prisma/client'
import type { CreateReservedInput } from '@/app/requests/types/requests.types'

interface RequestDelegateMock {
	create: ReturnType<typeof vi.fn>
	count: ReturnType<typeof vi.fn>
	findMany: ReturnType<typeof vi.fn>
	findUnique: ReturnType<typeof vi.fn>
	updateMany: ReturnType<typeof vi.fn>
}

interface RequestResourceDelegateMock {
	findMany: ReturnType<typeof vi.fn>
}

interface RequestEventDelegateMock {
	create: ReturnType<typeof vi.fn>
	findMany: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	request: RequestDelegateMock
	requestEvent: RequestEventDelegateMock
	requestResource: RequestResourceDelegateMock
}

const CREATED_AT = new Date('2026-01-01T10:00:00.000Z')
const UPDATED_AT = new Date('2026-01-01T10:00:05.000Z')
const EXPIRY = new Date('2026-01-01T10:15:00.000Z')
const PAYLOAD_HASH = 'f'.repeat(64)

const ROW = {
	id: 'request-1',
	status: 'RESERVED',
	quantity: 2n,
	expiry: EXPIRY,
	reasonCode: null,
	createdAt: CREATED_AT,
	updatedAt: UPDATED_AT,
	customerId: 'customer-1',
	productId: 'product-1',
	regionId: 'region-1',
	payloadHash: PAYLOAD_HASH,
	product: { sku: 'sku-1' },
	region: { code: 'eu-west' },
}

const SELECT = {
	id: true,
	quantity: true,
	status: true,
	expiry: true,
	reasonCode: true,
	customerId: true,
	productId: true,
	regionId: true,
	payloadHash: true,
	createdAt: true,
	updatedAt: true,
	product: { select: { sku: true } },
	region: { select: { code: true } },
}

const RECORD = {
	id: 'request-1',
	status: 'RESERVED',
	productSku: 'sku-1',
	regionCode: 'eu-west',
	quantity: 2n,
	expiry: EXPIRY,
	reasonCode: null,
	createdAt: CREATED_AT,
	updatedAt: UPDATED_AT,
	customerId: 'customer-1',
	productId: 'product-1',
	regionId: 'region-1',
	payloadHash: PAYLOAD_HASH,
}

const CREATE_INPUT: CreateReservedInput = {
	customerId: 'customer-1',
	productId: 'product-1',
	regionId: 'region-1',
	quantity: 2n,
	idempotencyKey: 'key-1',
	payloadHash: PAYLOAD_HASH,
	expiry: EXPIRY,
	expansion: [
		{ resourceId: 'resource-cpu', quantity: 4000n },
		{ resourceId: 'resource-memory', quantity: 8192n },
	],
}

async function createRepository(): Promise<{
	repository: RequestsRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		request: {
			create: vi.fn(),
			count: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			updateMany: vi.fn(),
		},
		requestEvent: { create: vi.fn(), findMany: vi.fn() },
		requestResource: { findMany: vi.fn() },
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			RequestsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(RequestsRepository), prisma }
}

function transactionOf(prisma: PrismaMock): Prisma.TransactionClient {
	return prisma as unknown as Prisma.TransactionClient
}

describe('RequestsRepository', () => {
	it('finds a request by (customer, idempotency key) and maps the record', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.findUnique.mockResolvedValue(ROW)

		await expect(
			repository.findByIdempotencyKey(
				transactionOf(prisma),
				'customer-1',
				'key-1',
			),
		).resolves.toEqual(RECORD)

		expect(prisma.request.findUnique).toHaveBeenCalledExactlyOnceWith({
			where: {
				customerId_idempotencyKey: {
					customerId: 'customer-1',
					idempotencyKey: 'key-1',
				},
			},
			select: SELECT,
		})
	})

	it('returns null when no request carries the idempotency key', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.findUnique.mockResolvedValue(null)

		await expect(
			repository.findByIdempotencyKey(
				transactionOf(prisma),
				'customer-1',
				'missing',
			),
		).resolves.toBeNull()
	})

	it('finds a request by id and maps the record', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.findUnique.mockResolvedValue(ROW)

		await expect(repository.findById(transactionOf(prisma), 'request-1')).resolves.toEqual(RECORD)

		expect(prisma.request.findUnique).toHaveBeenCalledExactlyOnceWith({
			where: { id: 'request-1' },
			select: SELECT,
		})
	})

	it('returns null for an unknown id', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.findUnique.mockResolvedValue(null)

		await expect(repository.findById(transactionOf(prisma), 'missing')).resolves.toBeNull()
	})

	it('creates a Reserved request with its snapshot rows and opening event in one nested write', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.create.mockResolvedValue(ROW)

		await expect(
			repository.createReserved(transactionOf(prisma), CREATE_INPUT),
		).resolves.toEqual(RECORD)

		expect(prisma.request.create).toHaveBeenCalledExactlyOnceWith({
			data: {
				customerId: 'customer-1',
				productId: 'product-1',
				regionId: 'region-1',
				quantity: 2n,
				idempotencyKey: 'key-1',
				payloadHash: PAYLOAD_HASH,
				status: 'RESERVED',
				reasonCode: null,
				expiry: EXPIRY,
				resources: {
					create: [
						{ resourceId: 'resource-cpu', quantity: 4000n },
						{ resourceId: 'resource-memory', quantity: 8192n },
					],
				},
				events: {
					create: { fromStatus: null, toStatus: 'RESERVED', actor: 'CUSTOMER' },
				},
			},
			select: SELECT,
		})
	})

	it('creates a Rejected request with no snapshot rows and the reason on its event', async () => {
		const { repository, prisma } = await createRepository()
		const rejectedRow = {
			...ROW,
			status: 'REJECTED',
			expiry: null,
			reasonCode: 'INSUFFICIENT_CAPACITY',
		}
		prisma.request.create.mockResolvedValue(rejectedRow)

		const record = await repository.createRejected(transactionOf(prisma), {
			customerId: 'customer-1',
			productId: 'product-1',
			regionId: 'region-1',
			quantity: 2n,
			idempotencyKey: 'key-1',
			payloadHash: PAYLOAD_HASH,
			reasonCode: 'INSUFFICIENT_CAPACITY',
		})

		expect(record).toMatchObject({ status: 'REJECTED', reasonCode: 'INSUFFICIENT_CAPACITY' })

		const [call] = prisma.request.create.mock.calls[0] as [{
			data: {
				status: string
				reasonCode: string
				expiry: Date | null
				events: { create: { reason: string } }
				resources?: unknown
			}
		}]

		expect(call.data.status).toBe('REJECTED')
		expect(call.data.reasonCode).toBe('INSUFFICIENT_CAPACITY')
		expect(call.data.expiry).toBeNull()
		expect(call.data.events.create).toMatchObject({ reason: 'INSUFFICIENT_CAPACITY' })
		expect(call.data).not.toHaveProperty('resources')
	})

	it('counts only the active statuses for the customer and product', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.count.mockResolvedValue(3)

		await expect(
			repository.countActive(transactionOf(prisma), 'customer-1', 'product-1'),
		).resolves.toBe(3)

		expect(prisma.request.count).toHaveBeenCalledExactlyOnceWith({
			where: {
				customerId: 'customer-1',
				productId: 'product-1',
				status: { in: ['RESERVED', 'CONFIRMED'] },
			},
		})
	})

	it('reads the stored snapshot rows for a request', async () => {
		const { repository, prisma } = await createRepository()
		const rows = [
			{ resourceId: 'resource-cpu', quantity: 4000n },
			{ resourceId: 'resource-memory', quantity: 8192n },
		]
		prisma.requestResource.findMany.mockResolvedValue(rows)

		await expect(repository.resourcesFor(transactionOf(prisma), 'request-1')).resolves.toEqual(rows)

		expect(prisma.requestResource.findMany).toHaveBeenCalledExactlyOnceWith({
			where: { requestId: 'request-1' },
			select: { resourceId: true, quantity: true },
		})
	})

	it('pages with a keyset cursor and reports a next page', async () => {
		const { repository, prisma } = await createRepository()
		const rows = [
			{ ...ROW, id: 'request-3', createdAt: new Date('2026-01-03T00:00:00.000Z') },
			{ ...ROW, id: 'request-2', createdAt: new Date('2026-01-02T00:00:00.000Z') },
			{ ...ROW, id: 'request-1', createdAt: new Date('2026-01-01T00:00:00.000Z') },
		]
		prisma.request.findMany.mockResolvedValue(rows)

		const result = await repository.list(transactionOf(prisma), {
			customerId: 'customer-1',
			filters: { status: 'RESERVED', productSku: 'sku-1' },
			pagination: { mode: 'cursor', limit: 2 },
		})

		expect(result.items.map(item => item.id)).toEqual(['request-3', 'request-2'])
		expect(result.items[0]).toEqual({
			...RECORD,
			id: 'request-3',
			createdAt: new Date('2026-01-03T00:00:00.000Z'),
		})
		expect(result.page).toEqual({
			mode: 'cursor',
			hasMore: true,
			nextCursor: encodeCursor({
				createdAt: new Date('2026-01-02T00:00:00.000Z'),
				id: 'request-2',
			}),
		})

		expect(prisma.request.findMany).toHaveBeenCalledExactlyOnceWith({
			where: {
				customerId: 'customer-1',
				status: 'RESERVED',
				product: { sku: 'sku-1' },
			},
			orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
			take: 3,
			select: SELECT,
		})
	})

	it('applies the keyset anchor when a cursor is supplied', async () => {
		const { repository, prisma } = await createRepository()
		const anchor = { createdAt: new Date('2026-01-02T00:00:00.000Z'), id: 'request-2' }
		prisma.request.findMany.mockResolvedValue([{ ...ROW, id: 'request-1' }])

		const result = await repository.list(transactionOf(prisma), {
			customerId: 'customer-1',
			filters: { since: new Date('2026-01-01T00:00:00.000Z') },
			pagination: { mode: 'cursor', cursor: anchor, limit: 5 },
		})

		expect(result.page).toEqual({ mode: 'cursor', hasMore: false, nextCursor: null })

		expect(prisma.request.findMany).toHaveBeenCalledExactlyOnceWith({
			where: {
				customerId: 'customer-1',
				createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') },
				OR: [
					{ createdAt: { lt: anchor.createdAt } },
					{ createdAt: anchor.createdAt, id: { lt: anchor.id } },
				],
			},
			orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
			take: 6,
			select: SELECT,
		})
	})

	it('pages with an offset and reports the total', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.count.mockResolvedValue(7)
		prisma.request.findMany.mockResolvedValue([{ ...ROW, id: 'request-5' }])

		const result = await repository.list(transactionOf(prisma), {
			customerId: 'customer-1',
			filters: {},
			pagination: { mode: 'offset', offset: 4, limit: 1 },
		})

		expect(result).toEqual({
			items: [{ ...RECORD, id: 'request-5' }],
			page: { mode: 'offset', limit: 1, offset: 4, total: 7 },
		})

		expect(prisma.request.count).toHaveBeenCalledExactlyOnceWith({
			where: { customerId: 'customer-1' },
		})
		expect(prisma.request.findMany).toHaveBeenCalledExactlyOnceWith({
			where: { customerId: 'customer-1' },
			orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
			skip: 4,
			take: 1,
			select: SELECT,
		})
	})

	it('reads the event log oldest-first', async () => {
		const { repository, prisma } = await createRepository()
		const events = [
			{
				id: 'event-1',
				fromStatus: null,
				toStatus: 'RESERVED',
				actor: 'CUSTOMER',
				reason: null,
				occurredAt: CREATED_AT,
			},
			{
				id: 'event-2',
				fromStatus: 'RESERVED',
				toStatus: 'CONFIRMED',
				actor: 'CUSTOMER',
				reason: null,
				occurredAt: UPDATED_AT,
			},
		]
		prisma.requestEvent.findMany.mockResolvedValue(events)

		await expect(repository.events(transactionOf(prisma), 'request-1')).resolves.toEqual(events)

		expect(prisma.requestEvent.findMany).toHaveBeenCalledExactlyOnceWith({
			where: { requestId: 'request-1' },
			orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
			select: {
				id: true,
				fromStatus: true,
				toStatus: true,
				actor: true,
				reason: true,
				occurredAt: true,
			},
		})
	})

	it('wins a confirm transition with the customer-scoped guard and writes one event', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.updateMany.mockResolvedValue({ count: 1 })

		await expect(repository.transition(transactionOf(prisma), {
			id: 'request-1',
			customerId: 'customer-1',
			toStatus: 'CONFIRMED',
			actor: 'CUSTOMER',
			requireExpired: false,
			now: EXPIRY,
		})).resolves.toBe(true)

		expect(prisma.request.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: { id: 'request-1', customerId: 'customer-1', status: 'RESERVED' },
			data: { status: 'CONFIRMED' },
		})
		expect(prisma.requestEvent.create).toHaveBeenCalledExactlyOnceWith({
			data: {
				requestId: 'request-1',
				fromStatus: 'RESERVED',
				toStatus: 'CONFIRMED',
				actor: 'CUSTOMER',
				reason: null,
			},
		})
	})

	it('adds the expiry deadline and drops the customer filter for the System transition', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.updateMany.mockResolvedValue({ count: 1 })

		await expect(repository.transition(transactionOf(prisma), {
			id: 'request-1',
			toStatus: 'EXPIRED',
			actor: 'SYSTEM',
			requireExpired: true,
			now: EXPIRY,
		})).resolves.toBe(true)

		expect(prisma.request.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: { id: 'request-1', status: 'RESERVED', expiry: { lte: EXPIRY } },
			data: { status: 'EXPIRED' },
		})
		expect(prisma.requestEvent.create).toHaveBeenCalledExactlyOnceWith({
			data: {
				requestId: 'request-1',
				fromStatus: 'RESERVED',
				toStatus: 'EXPIRED',
				actor: 'SYSTEM',
				reason: null,
			},
		})
	})

	it('loses the transition without writing an event when no row matches the guard', async () => {
		const { repository, prisma } = await createRepository()
		prisma.request.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.transition(transactionOf(prisma), {
			id: 'request-1',
			customerId: 'customer-1',
			toStatus: 'CANCELLED',
			actor: 'CUSTOMER',
			requireExpired: false,
			now: EXPIRY,
		})).resolves.toBe(false)

		expect(prisma.requestEvent.create).not.toHaveBeenCalled()
	})
})
