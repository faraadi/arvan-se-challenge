import { Test } from '@nestjs/testing'
import { Prisma } from '@prisma/client'
import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { AppException } from '@/lib/utils/app.exception'
import { TX_OPTIONS } from '@/app/requests/requests.constant'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { ContractsService } from '@/app/contracts/providers/contracts.service'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { OfferingsService } from '@/app/catalog/offerings/providers/offerings.service'
import { effectiveTtlSeconds, isTransientError, payloadHash } from '@/app/requests/utils/requests.utils'

import type { Mock } from 'vitest'
import type { ContractRow } from '@/app/contracts/types/contracts.types'
import type { RegionView } from '@/app/catalog/regions/types/region.types'
import type { ProductView } from '@/app/catalog/products/types/product.types'
import type { CapacityPoolKey, ReservationItem } from '@/app/capacity/types/capacity.types'
import type {
	CreateRejectedInput,
	CreateReservedInput,
	ListRequestsParams,
	RequestEventView,
	RequestRecord,
	RequestResourceView,
	SubmitInput,
	SubmitResult,
	TransitionInput,
} from '@/app/requests/types/requests.types'

interface RequestsRepositoryMock {
	countActive: Mock<(tx: Prisma.TransactionClient, customerId: string, productId: string) => Promise<number>>
	createRejected: Mock<(tx: Prisma.TransactionClient, input: CreateRejectedInput) => Promise<RequestRecord>>
	createReserved: Mock<(tx: Prisma.TransactionClient, input: CreateReservedInput) => Promise<RequestRecord>>
	events: Mock<(tx: Prisma.TransactionClient, requestId: string) => Promise<RequestEventView[]>>
	findById: Mock<(tx: Prisma.TransactionClient, id: string) => Promise<RequestRecord | null>>
	findByIdempotencyKey: Mock<(
		tx: Prisma.TransactionClient,
		customerId: string,
		idempotencyKey: string,
	) => Promise<RequestRecord | null>>
	list: Mock<(tx: Prisma.TransactionClient, params: ListRequestsParams) => Promise<{
		items: RequestRecord[]
		page: {
			mode: 'cursor'
			nextCursor: string | null
			hasMore: boolean
		} | {
			mode: 'offset'
			limit: number
			offset: number
			total: number
		}
	}>>
	resourcesFor: Mock<(tx: Prisma.TransactionClient, requestId: string) => Promise<RequestResourceView[]>>
	transition: Mock<(tx: Prisma.TransactionClient, input: TransitionInput) => Promise<boolean>>
}

type TransactionCallbackSpy = (callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: unknown) => Promise<unknown>

interface PrismaMock {
	$transaction: Mock<TransactionCallbackSpy>
}

interface MetricsServiceMock {
	recordTransition: Mock<(type: string) => void>
	recordIdempotentReplay: Mock<() => void>
}

interface ProductsServiceMock {
	getProductWithBundle: Mock<(sku: string) => Promise<ProductView>>
}

interface RegionsServiceMock {
	getRegionByCode: Mock<(code: string) => Promise<RegionView>>
}

interface OfferingsServiceMock {
	offeringExists: Mock<(productId: string, regionId: string) => Promise<boolean>>
}

interface CapacityServiceMock {
	poolsExist: Mock<(items: CapacityPoolKey[]) => Promise<boolean>>
	reserveBundle: Mock<(tx: Prisma.TransactionClient, items: ReservationItem[]) => Promise<void>>
	commitReservation: Mock<(tx: Prisma.TransactionClient, items: ReservationItem[]) => Promise<void>>
	releaseReservation: Mock<(tx: Prisma.TransactionClient, items: ReservationItem[]) => Promise<void>>
}

interface ContractsServiceMock {
	reserveContract: Mock<(
		tx: Prisma.TransactionClient,
		usage: { customerId: string, productId: string, qty: bigint },
	) => Promise<ContractRow>>
	commitContractUsage: Mock<(
		tx: Prisma.TransactionClient,
		usage: { customerId: string, productId: string, qty: bigint },
	) => Promise<void>>
	releaseContractUsage: Mock<(
		tx: Prisma.TransactionClient,
		usage: { customerId: string, productId: string, qty: bigint },
	) => Promise<void>>
}

const NOW = new Date('2026-01-01T00:00:00.000Z')

const TX = {} as Prisma.TransactionClient

const RESERVATIONS = {
	defaultTtlSeconds: 900,
}

const PRODUCT: ProductView = {
	id: 'product-1',
	sku: 'sku-1',
	name: 'Compute',
	isActive: true,
	increment: 1n,
	maxPerRequest: 100n,
	resources: [
		{ resourceId: 'resource-cpu', quantityPerUnit: 2000n },
		{ resourceId: 'resource-memory', quantityPerUnit: 4096n },
	],
}

const REGION: RegionView = { id: 'region-1', code: 'eu-west', name: 'EU West' }

const CONTRACT_ROW: ContractRow = {
	ceiling: 10n,
	maxPerCustomer: null,
	reserved: 2n,
	allocated: 0n,
}

const BASE_INPUT: SubmitInput = {
	productSku: 'sku-1',
	regionCode: 'eu-west',
	quantity: 2n,
	idempotencyKey: 'key-1',
}

const BASE_HASH = payloadHash('sku-1', 'eu-west', 2n, RESERVATIONS.defaultTtlSeconds)

const RECORD: RequestRecord = {
	id: 'request-1',
	status: 'RESERVED',
	productSku: 'sku-1',
	regionCode: 'eu-west',
	quantity: 2n,
	expiry: new Date(NOW.getTime() + 900_000),
	reasonCode: null,
	createdAt: NOW,
	updatedAt: NOW,
	customerId: 'customer-1',
	productId: 'product-1',
	regionId: 'region-1',
	payloadHash: BASE_HASH,
}

const REJECTED_RECORD: RequestRecord = {
	...RECORD,
	id: 'request-rejected',
	status: 'REJECTED',
	expiry: null,
	reasonCode: 'PRODUCT_INACTIVE',
}

const CONFIRMED_RECORD: RequestRecord = { ...RECORD, status: 'CONFIRMED' }

const CANCELLED_RECORD: RequestRecord = { ...RECORD, status: 'CANCELLED' }

const EXPIRED_RECORD: RequestRecord = { ...RECORD, status: 'EXPIRED' }

const LIVE_RECORD: RequestRecord = {
	...RECORD,
	expiry: new Date(Date.now() + 60_000),
}

const STALE_RECORD: RequestRecord = {
	...RECORD,
	expiry: new Date(Date.now() - 60_000),
}

const SNAPSHOT: RequestResourceView[] = [
	{ resourceId: 'resource-cpu', quantity: 4000n },
	{ resourceId: 'resource-memory', quantity: 8192n },
]

const CLIENT_VERSION = '6.19.3'

/** The empirical shape of the capacity CHECK violation on this stack. */
function capacityCheckViolation(): Prisma.PrismaClientUnknownRequestError {
	return new Prisma.PrismaClientUnknownRequestError(
		'Error occurred during query execution:\nQueryError(PostgresError { code: "23514", '
		+ 'severity: "ERROR", message: "new row for relation \\"capacity\\" violates check '
		+ 'constraint \\"capacity_within_total_check\\"", detail: None })',
		{ clientVersion: CLIENT_VERSION },
	)
}

/** The empirical shape of a PostgreSQL deadlock on this stack. */
function deadlockViolation(): Prisma.PrismaClientUnknownRequestError {
	return new Prisma.PrismaClientUnknownRequestError(
		'Error occurred during query execution:\nQueryError(PostgresError { code: "40P01", '
		+ 'severity: "ERROR", message: "deadlock detected" })',
		{ clientVersion: CLIENT_VERSION },
	)
}

function uniqueViolation(target?: unknown): Prisma.PrismaClientKnownRequestError {
	return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
		code: 'P2002',
		clientVersion: CLIENT_VERSION,
		...(target === undefined ? {} : { meta: { target } }),
	})
}

interface ServiceFixture {
	service: RequestsService
	calls: string[]
	repository: RequestsRepositoryMock
	prisma: PrismaMock
	products: ProductsServiceMock
	regions: RegionsServiceMock
	offerings: OfferingsServiceMock
	capacity: CapacityServiceMock
	contracts: ContractsServiceMock
}

async function createService(): Promise<ServiceFixture> {
	const calls: string[] = []

	const repository: RequestsRepositoryMock = {
		countActive: vi.fn(),
		createRejected: vi.fn(),
		createReserved: vi.fn(),
		events: vi.fn(),
		findById: vi.fn(),
		findByIdempotencyKey: vi.fn(),
		list: vi.fn(),
		resourcesFor: vi.fn(),
		transition: vi.fn(),
	}
	const products: ProductsServiceMock = { getProductWithBundle: vi.fn() }
	const regions: RegionsServiceMock = { getRegionByCode: vi.fn() }
	const offerings: OfferingsServiceMock = { offeringExists: vi.fn() }
	const capacity: CapacityServiceMock = {
		poolsExist: vi.fn(),
		reserveBundle: vi.fn(),
		commitReservation: vi.fn(),
		releaseReservation: vi.fn(),
	}
	const contracts: ContractsServiceMock = {
		reserveContract: vi.fn(),
		commitContractUsage: vi.fn(),
		releaseContractUsage: vi.fn(),
	}
	const prisma: PrismaMock = { $transaction: vi.fn() }
	const metrics: MetricsServiceMock = {
		recordTransition: vi.fn(),
		recordIdempotentReplay: vi.fn(),
	}

	repository.findById.mockResolvedValue(null)
	repository.list.mockResolvedValue({
		items: [],
		page: { mode: 'offset', limit: 50, offset: 0, total: 0 },
	})
	repository.resourcesFor.mockResolvedValue([])
	repository.transition.mockResolvedValue(false)
	repository.events.mockResolvedValue([])
	capacity.commitReservation.mockResolvedValue()
	capacity.releaseReservation.mockResolvedValue()
	contracts.commitContractUsage.mockResolvedValue()
	contracts.releaseContractUsage.mockResolvedValue()

	repository.findByIdempotencyKey.mockImplementation(() => {
		calls.push('findByIdempotencyKey')
		return Promise.resolve(null)
	})
	products.getProductWithBundle.mockImplementation(() => {
		calls.push('getProductWithBundle')
		return Promise.resolve(PRODUCT)
	})
	regions.getRegionByCode.mockImplementation(() => {
		calls.push('getRegionByCode')
		return Promise.resolve(REGION)
	})
	offerings.offeringExists.mockImplementation(() => {
		calls.push('offeringExists')
		return Promise.resolve(true)
	})
	capacity.poolsExist.mockImplementation(() => {
		calls.push('poolsExist')
		return Promise.resolve(true)
	})
	prisma.$transaction.mockImplementation((callback) => {
		calls.push('transaction')
		return callback(TX)
	})
	contracts.reserveContract.mockImplementation(() => {
		calls.push('reserveContract')
		return Promise.resolve(CONTRACT_ROW)
	})
	repository.countActive.mockImplementation(() => {
		calls.push('countActive')
		return Promise.resolve(0)
	})
	capacity.reserveBundle.mockImplementation(() => {
		calls.push('reserveBundle')
		return Promise.resolve()
	})
	repository.createReserved.mockImplementation(() => {
		calls.push('createReserved')
		return Promise.resolve(RECORD)
	})
	repository.createRejected.mockImplementation(() => {
		calls.push('createRejected')
		return Promise.resolve(REJECTED_RECORD)
	})

	const moduleRef = await Test.createTestingModule({
		providers: [
			RequestsService,
			{ provide: PrismaService, useValue: prisma },
			{ provide: RequestsRepository, useValue: repository },
			{ provide: ProductsService, useValue: products },
			{ provide: RegionsService, useValue: regions },
			{ provide: OfferingsService, useValue: offerings },
			{ provide: CapacityService, useValue: capacity },
			{ provide: ContractsService, useValue: contracts },
			{ provide: MetricsService, useValue: metrics },
			{
				provide: ConfigService,
				useValue: {
					getOrThrow: (key: string) => {
						if (key === 'reservations.defaultTtlSeconds') {
							return RESERVATIONS.defaultTtlSeconds
						}

						throw new Error(`unexpected config key: ${key}`)
					},
				},
			},
		],
	}).compile()

	return {
		service: moduleRef.get(RequestsService),
		calls,
		repository,
		prisma,
		products,
		regions,
		offerings,
		capacity,
		contracts,
	}
}

function createdInput(repository: RequestsRepositoryMock): CreateReservedInput {
	const [, input] = repository.createReserved.mock.calls[0]!
	return input
}

function rejectedInput(repository: RequestsRepositoryMock): CreateRejectedInput {
	const [, input] = repository.createRejected.mock.calls[0]!
	return input
}

describe('RequestsService', () => {
	describe('submit', () => {
		it('reserves the bundle in one transaction, in the documented step order', async () => {
			const { service, calls, repository, offerings, capacity, contracts } = await createService()

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(false)
			expect(result.request).toEqual({
				id: 'request-1',
				status: 'RESERVED',
				productSku: 'sku-1',
				regionCode: 'eu-west',
				quantity: 2n,
				expiry: RECORD.expiry,
				reasonCode: null,
				createdAt: NOW,
				updatedAt: NOW,
			})
			expect(result.request).not.toHaveProperty('customerId')
			expect(result.request).not.toHaveProperty('payloadHash')

			expect(calls).toEqual([
				'findByIdempotencyKey',
				'getProductWithBundle',
				'getRegionByCode',
				'offeringExists',
				'poolsExist',
				'transaction',
				'reserveContract',
				'countActive',
				'reserveBundle',
				'createReserved',
			])

			expect(repository.findByIdempotencyKey).toHaveBeenCalledExactlyOnceWith(
				expect.anything(),
				'customer-1',
				'key-1',
			)
			expect(contracts.reserveContract).toHaveBeenCalledExactlyOnceWith(TX, {
				customerId: 'customer-1',
				productId: 'product-1',
				qty: 2n,
			})
			expect(offerings.offeringExists).toHaveBeenCalledExactlyOnceWith('product-1', 'region-1')
			expect(capacity.poolsExist).toHaveBeenCalledExactlyOnceWith([
				{ resourceId: 'resource-cpu', regionId: 'region-1' },
				{ resourceId: 'resource-memory', regionId: 'region-1' },
			])
			expect(repository.countActive).toHaveBeenCalledExactlyOnceWith(TX, 'customer-1', 'product-1')
			expect(capacity.reserveBundle).toHaveBeenCalledExactlyOnceWith(TX, [
				{ resourceId: 'resource-cpu', regionId: 'region-1', qty: 4000n },
				{ resourceId: 'resource-memory', regionId: 'region-1', qty: 8192n },
			])
		})

		it('hashes the effective terms and stamps the default expiry', async () => {
			const { service, repository, prisma } = await createService()
			const before = Date.now()

			await service.submit('customer-1', BASE_INPUT)

			const input = createdInput(repository)
			const after = Date.now()

			expect(input.payloadHash).toBe(BASE_HASH)
			expect(input.payloadHash).toMatch(/^[0-9a-f]{64}$/)
			expect(input.expiry.getTime()).toBeGreaterThanOrEqual(before + 900_000)
			expect(input.expiry.getTime()).toBeLessThanOrEqual(after + 900_000)
			expect(prisma.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), TX_OPTIONS)
			expect(TX_OPTIONS).toEqual({ maxWait: 20_000, timeout: 30_000 })
		})

		it('replays the original request when the same key carries the same payload', async () => {
			const { service, repository, products, prisma } = await createService()
			repository.findByIdempotencyKey.mockResolvedValue(RECORD)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(true)
			expect(result.request).toEqual({
				id: 'request-1',
				status: 'RESERVED',
				productSku: 'sku-1',
				regionCode: 'eu-west',
				quantity: 2n,
				expiry: RECORD.expiry,
				reasonCode: null,
				createdAt: NOW,
				updatedAt: NOW,
			})
			expect(products.getProductWithBundle).not.toHaveBeenCalled()
			expect(prisma.$transaction).not.toHaveBeenCalled()
		})

		it('rejects the same key with different terms as an idempotency conflict', async () => {
			const { service, repository, prisma } = await createService()
			repository.findByIdempotencyKey.mockResolvedValue({ ...RECORD, payloadHash: 'a'.repeat(64) })

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toMatchObject({
				code: 'IDEMPOTENCY_CONFLICT',
			})
			expect(prisma.$transaction).not.toHaveBeenCalled()
		})

		it('shortens the expiry when the requested TTL is below the default', async () => {
			vi.useFakeTimers()
			vi.setSystemTime(NOW)

			try {
				const { service, repository } = await createService()

				await service.submit('customer-1', { ...BASE_INPUT, reservationTtlSeconds: 60 })

				expect(createdInput(repository).expiry).toEqual(new Date(NOW.getTime() + 60_000))
				expect(createdInput(repository).payloadHash)
					.toBe(payloadHash('sku-1', 'eu-west', 2n, 60))
			}
			finally {
				vi.useRealTimers()
			}
		})

		it('never extends the expiry above the default TTL', async () => {
			vi.useFakeTimers()
			vi.setSystemTime(NOW)

			try {
				const { service, repository } = await createService()

				await service.submit('customer-1', { ...BASE_INPUT, reservationTtlSeconds: 5000 })

				expect(createdInput(repository).expiry).toEqual(new Date(NOW.getTime() + 900_000))
			}
			finally {
				vi.useRealTimers()
			}
		})

		it('falls back to the default TTL for non-positive overrides', async () => {
			vi.useFakeTimers()
			vi.setSystemTime(NOW)

			try {
				const { service, repository } = await createService()

				await service.submit('customer-1', { ...BASE_INPUT, reservationTtlSeconds: 0 })

				expect(createdInput(repository).expiry).toEqual(new Date(NOW.getTime() + 900_000))
			}
			finally {
				vi.useRealTimers()
			}
		})

		it('retries a transient failure and succeeds on the next attempt', async () => {
			const { service, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(
				new Prisma.PrismaClientKnownRequestError('deadlock detected', {
					code: '40P01',
					clientVersion: '6.19.3',
				}),
			)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(false)
			expect(prisma.$transaction).toHaveBeenCalledTimes(2)
		})

		it('gives up after three attempts of a transient failure', async () => {
			const { service, prisma } = await createService()
			const error = new Prisma.PrismaClientKnownRequestError('write conflict', {
				code: 'P2034',
				clientVersion: '6.19.3',
			})
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
			expect(prisma.$transaction).toHaveBeenCalledTimes(3)
		})

		it('never retries a deterministic failure', async () => {
			const { service, prisma } = await createService()
			const error = new Prisma.PrismaClientKnownRequestError('check constraint failed', {
				code: '23514',
				clientVersion: '6.19.3',
			})
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
			expect(prisma.$transaction).toHaveBeenCalledTimes(1)
		})

		it('never retries a domain exception that is not a gate outcome', async () => {
			const { service, prisma } = await createService()
			prisma.$transaction.mockRejectedValue(new AppException('IDEMPOTENCY_CONFLICT'))

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toMatchObject({
				code: 'IDEMPOTENCY_CONFLICT',
			})
			expect(prisma.$transaction).toHaveBeenCalledTimes(1)
		})

		it('retries the whole flow, not just the reservation transaction', async () => {
			const { service, repository, products, prisma } = await createService()
			repository.findByIdempotencyKey.mockRejectedValueOnce(deadlockViolation())

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(false)
			expect(repository.findByIdempotencyKey).toHaveBeenCalledTimes(2)
			expect(products.getProductWithBundle).toHaveBeenCalledTimes(1)
			expect(prisma.$transaction).toHaveBeenCalledTimes(1)
		})
	})

	describe('submit gates', () => {
		function expectRejected(
			result: SubmitResult,
			repository: RequestsRepositoryMock,
			reasonCode: string,
		): void {
			expect(result.replayed).toBe(false)
			expect(result.request.status).toBe('REJECTED')
			expect(result.request.reasonCode).toBe(REJECTED_RECORD.reasonCode)
			expect(rejectedInput(repository).reasonCode).toBe(reasonCode)
		}

		it('rejects an inactive product before any other gate', async () => {
			const { service, repository, products, offerings, capacity, contracts } = await createService()
			products.getProductWithBundle.mockResolvedValue({ ...PRODUCT, isActive: false })

			const result = await service.submit('customer-1', BASE_INPUT)

			expectRejected(result, repository, 'PRODUCT_INACTIVE')
			expect(offerings.offeringExists).not.toHaveBeenCalled()
			expect(capacity.poolsExist).not.toHaveBeenCalled()
			expect(contracts.reserveContract).not.toHaveBeenCalled()
			expect(capacity.reserveBundle).not.toHaveBeenCalled()
			expect(repository.createReserved).not.toHaveBeenCalled()
		})

		it('persists NOT_OFFERED_IN_REGION', async () => {
			const { service, repository, offerings, capacity, contracts } = await createService()
			offerings.offeringExists.mockResolvedValue(false)

			const result = await service.submit('customer-1', BASE_INPUT)

			expectRejected(result, repository, 'NOT_OFFERED_IN_REGION')
			expect(capacity.poolsExist).not.toHaveBeenCalled()
			expect(contracts.reserveContract).not.toHaveBeenCalled()
		})

		it('persists CAPACITY_POOL_MISSING', async () => {
			const { service, repository, capacity, contracts } = await createService()
			capacity.poolsExist.mockResolvedValue(false)

			const result = await service.submit('customer-1', BASE_INPUT)

			expectRejected(result, repository, 'CAPACITY_POOL_MISSING')
			expect(contracts.reserveContract).not.toHaveBeenCalled()
		})

		it('persists QUANTITY_NOT_MULTIPLE', async () => {
			const { service, repository, products, contracts } = await createService()
			products.getProductWithBundle.mockResolvedValue({ ...PRODUCT, increment: 3n })

			const result = await service.submit('customer-1', BASE_INPUT)

			expectRejected(result, repository, 'QUANTITY_NOT_MULTIPLE')
			expect(contracts.reserveContract).not.toHaveBeenCalled()
		})

		it('persists EXCEEDS_MAX_PER_REQUEST', async () => {
			const { service, repository, products, contracts } = await createService()
			products.getProductWithBundle.mockResolvedValue({ ...PRODUCT, maxPerRequest: 1n })

			const result = await service.submit('customer-1', BASE_INPUT)

			expectRejected(result, repository, 'EXCEEDS_MAX_PER_REQUEST')
			expect(contracts.reserveContract).not.toHaveBeenCalled()
		})

		it('rejects when the active count has reached maxPerCustomer', async () => {
			const { service, repository, contracts } = await createService()
			contracts.reserveContract.mockResolvedValue({ ...CONTRACT_ROW, maxPerCustomer: 2 })
			repository.countActive.mockResolvedValue(2)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('REJECTED')
			expect(rejectedInput(repository).reasonCode).toBe('ACTIVE_REQUEST_CAP_REACHED')
			expect(repository.createReserved).not.toHaveBeenCalled()
		})

		it('reserves while the active count is below maxPerCustomer', async () => {
			const { service, repository, contracts } = await createService()
			contracts.reserveContract.mockResolvedValue({ ...CONTRACT_ROW, maxPerCustomer: 3 })
			repository.countActive.mockResolvedValue(2)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('RESERVED')
		})

		it('treats maxPerCustomer null as no cap', async () => {
			const { service, repository } = await createService()
			repository.countActive.mockResolvedValue(99)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('RESERVED')
		})

		it('maps a missing quota row to a rejection', async () => {
			const { service, repository, contracts } = await createService()
			contracts.reserveContract.mockRejectedValue(new AppException('NO_QUOTA_ROW'))

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('REJECTED')
			expect(rejectedInput(repository).reasonCode).toBe('NO_QUOTA_ROW')
			expect(repository.createReserved).not.toHaveBeenCalled()
		})

		it('maps a quota ceiling breach to a rejection', async () => {
			const { service, repository, contracts } = await createService()
			contracts.reserveContract.mockRejectedValue(new AppException('QUOTA_CEILING_EXCEEDED'))

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('REJECTED')
			expect(rejectedInput(repository).reasonCode).toBe('QUOTA_CEILING_EXCEEDED')
		})

		it('maps a vanished capacity pool to a rejection', async () => {
			const { service, repository, capacity } = await createService()
			capacity.reserveBundle.mockRejectedValue(new AppException('CAPACITY_POOL_MISSING'))

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('REJECTED')
			expect(rejectedInput(repository).reasonCode).toBe('CAPACITY_POOL_MISSING')
		})

		it('maps the capacity CHECK violation to INSUFFICIENT_CAPACITY', async () => {
			const { service, repository, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(capacityCheckViolation())

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.request.status).toBe('REJECTED')
			expect(rejectedInput(repository).reasonCode).toBe('INSUFFICIENT_CAPACITY')
			expect(prisma.$transaction).toHaveBeenCalledTimes(2)
		})

		it('rethrows a 23514 that is not the capacity constraint', async () => {
			const { service, repository, prisma } = await createService()
			const error = new Prisma.PrismaClientUnknownRequestError(
				'QueryError(PostgresError { code: "23514", message: "new row for relation '
				+ '\\"requests\\" violates check constraint \\"requests_quantity_check\\"" })',
				{ clientVersion: CLIENT_VERSION },
			)
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
			expect(repository.createRejected).not.toHaveBeenCalled()
			expect(prisma.$transaction).toHaveBeenCalledTimes(1)
		})

		it('inserts every rejection in its own transaction', async () => {
			const { service, prisma, offerings } = await createService()
			offerings.offeringExists.mockResolvedValue(false)

			await service.submit('customer-1', BASE_INPUT)

			expect(prisma.$transaction).toHaveBeenCalledExactlyOnceWith(
				expect.any(Function),
				TX_OPTIONS,
			)
		})

		it('rethrows a failure of the rejection insert that is not an idempotency race', async () => {
			const { service, prisma, offerings } = await createService()
			const error = new Error('rejection insert failed')
			offerings.offeringExists.mockResolvedValue(false)
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
		})
	})

	describe('idempotency races', () => {
		it('replays the winner when the reservation insert loses the unique race', async () => {
			const { service, repository, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(uniqueViolation(['customer_id', 'idempotency_key']))
			repository.findByIdempotencyKey
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(RECORD)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(true)
			expect(result.request.id).toBe('request-1')
		})

		it('accepts the comma-string target form of the unique violation', async () => {
			const { service, repository, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(uniqueViolation('customer_id,idempotency_key'))
			repository.findByIdempotencyKey
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(RECORD)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(true)
		})

		it('reports a conflict when the unique race winner carried different terms', async () => {
			const { service, repository, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(uniqueViolation(['customer_id', 'idempotency_key']))
			repository.findByIdempotencyKey
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce({ ...RECORD, payloadHash: 'a'.repeat(64) })

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toMatchObject({
				code: 'IDEMPOTENCY_CONFLICT',
			})
		})

		it('rethrows a unique violation on another constraint', async () => {
			const { service, repository, prisma } = await createService()
			const error = uniqueViolation(['api_key_hash'])
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
			expect(repository.findByIdempotencyKey).toHaveBeenCalledOnce()
		})

		it('rethrows a unique violation whose target has an unknown shape', async () => {
			const { service, repository, prisma } = await createService()
			const error = uniqueViolation({ fields: ['customer_id', 'idempotency_key'] })
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
			expect(repository.findByIdempotencyKey).toHaveBeenCalledOnce()
		})

		it('reports a conflict for a stored hash of a different length', async () => {
			const { service, repository, prisma } = await createService()
			prisma.$transaction.mockRejectedValueOnce(uniqueViolation(['customer_id', 'idempotency_key']))
			repository.findByIdempotencyKey
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce({ ...RECORD, payloadHash: 'short' })

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toMatchObject({
				code: 'IDEMPOTENCY_CONFLICT',
			})
		})

		it('rethrows a unique violation without a target', async () => {
			const { service, prisma } = await createService()
			const error = uniqueViolation()
			prisma.$transaction.mockRejectedValue(error)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
		})

		it('rethrows the original error when no winner can be read back', async () => {
			const { service, repository, prisma } = await createService()
			const error = uniqueViolation(['customer_id', 'idempotency_key'])
			prisma.$transaction.mockRejectedValue(error)
			repository.findByIdempotencyKey.mockResolvedValue(null)

			await expect(service.submit('customer-1', BASE_INPUT)).rejects.toBe(error)
		})

		it('resolves a unique race lost by the rejection insert', async () => {
			const { service, repository, prisma, offerings } = await createService()
			offerings.offeringExists.mockResolvedValue(false)
			prisma.$transaction.mockRejectedValueOnce(uniqueViolation(['customer_id', 'idempotency_key']))
			repository.findByIdempotencyKey
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(REJECTED_RECORD)

			const result = await service.submit('customer-1', BASE_INPUT)

			expect(result.replayed).toBe(true)
			expect(result.request.id).toBe('request-rejected')
		})
	})

	describe('confirm', () => {
		it('wins the guard and shifts the snapshot from reserved to allocated in lock order', async () => {
			const { service, calls, repository, contracts, capacity, prisma } = await createService()
			repository.transition.mockImplementation((_tx, input) => {
				calls.push(`transition:${input.toStatus}`)
				// The lazy-expiry attempt loses on a live row, like the real guard.
				return Promise.resolve(input.toStatus !== 'EXPIRED')
			})
			repository.findById.mockImplementation(() => {
				calls.push('findById')
				return Promise.resolve(CONFIRMED_RECORD)
			})
			repository.resourcesFor.mockImplementation(() => {
				calls.push('resourcesFor')
				return Promise.resolve(SNAPSHOT)
			})
			contracts.commitContractUsage.mockImplementation(() => {
				calls.push('commitContractUsage')
				return Promise.resolve()
			})
			capacity.commitReservation.mockImplementation(() => {
				calls.push('commitReservation')
				return Promise.resolve()
			})

			const view = await service.confirm('customer-1', 'request-1')

			expect(view).toEqual({
				id: 'request-1',
				status: 'CONFIRMED',
				productSku: 'sku-1',
				regionCode: 'eu-west',
				quantity: 2n,
				expiry: RECORD.expiry,
				reasonCode: null,
				createdAt: NOW,
				updatedAt: NOW,
			})
			expect(view).not.toHaveProperty('customerId')
			expect(view).not.toHaveProperty('productId')
			expect(view).not.toHaveProperty('regionId')
			expect(view).not.toHaveProperty('payloadHash')

			expect(calls).toEqual([
				'transaction',
				'transition:EXPIRED',
				'transaction',
				'transition:CONFIRMED',
				'findById',
				'resourcesFor',
				'commitContractUsage',
				'commitReservation',
			])
			expect(prisma.$transaction).toHaveBeenCalledTimes(2)
			const [, transitionInput] = repository.transition.mock.calls[1]!
			expect(transitionInput).toMatchObject({
				id: 'request-1',
				customerId: 'customer-1',
				toStatus: 'CONFIRMED',
				actor: 'CUSTOMER',
				requireExpired: false,
			})
			expect(transitionInput.now).toBeInstanceOf(Date)
			expect(contracts.commitContractUsage).toHaveBeenCalledExactlyOnceWith(TX, {
				customerId: 'customer-1',
				productId: 'product-1',
				qty: 2n,
			})
			expect(capacity.commitReservation).toHaveBeenCalledExactlyOnceWith(TX, [
				{ resourceId: 'resource-cpu', regionId: 'region-1', qty: 4000n },
				{ resourceId: 'resource-memory', regionId: 'region-1', qty: 8192n },
			])
			expect(contracts.releaseContractUsage).not.toHaveBeenCalled()
			expect(capacity.releaseReservation).not.toHaveBeenCalled()
		})

		it('reports the terminal status when the guard matches no row', async () => {
			const { service, repository, contracts, capacity } = await createService()
			repository.transition.mockResolvedValue(false)
			repository.findById.mockResolvedValue(CONFIRMED_RECORD)

			await expect(service.confirm('customer-1', 'request-1')).rejects.toMatchObject({
				code: 'TERMINAL_STATE_CONFLICT',
				data: { status: 'CONFIRMED' },
			})
			expect(contracts.commitContractUsage).not.toHaveBeenCalled()
			expect(capacity.commitReservation).not.toHaveBeenCalled()
		})

		it('hides a request owned by another customer behind NOT_FOUND', async () => {
			const { service, repository } = await createService()
			repository.transition.mockResolvedValue(false)
			repository.findById.mockResolvedValue(RECORD)

			await expect(service.confirm('customer-2', 'request-1')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
		})

		it('reports NOT_FOUND for an unknown id', async () => {
			const { service, repository } = await createService()
			repository.transition.mockResolvedValue(false)
			repository.findById.mockResolvedValue(null)

			await expect(service.confirm('customer-1', 'missing')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
		})

		it('fails loudly when the guard won but the row cannot be read back', async () => {
			const { service, repository } = await createService()
			repository.transition.mockResolvedValue(true)
			repository.findById.mockResolvedValue(null)

			await expect(service.confirm('customer-1', 'request-1')).rejects.toMatchObject({
				code: 'INTERNAL_ERROR',
			})
		})
	})

	describe('cancel', () => {
		it('releases the contract before the capacity rows from the stored snapshot', async () => {
			const { service, calls, repository, contracts, capacity } = await createService()
			repository.transition.mockImplementation((_tx, input) => {
				calls.push(`transition:${input.toStatus}`)
				// The lazy-expiry attempt loses on a live row, like the real guard.
				return Promise.resolve(input.toStatus !== 'EXPIRED')
			})
			repository.findById.mockImplementation(() => {
				calls.push('findById')
				return Promise.resolve(CANCELLED_RECORD)
			})
			repository.resourcesFor.mockImplementation(() => {
				calls.push('resourcesFor')
				return Promise.resolve(SNAPSHOT)
			})
			contracts.releaseContractUsage.mockImplementation(() => {
				calls.push('releaseContractUsage')
				return Promise.resolve()
			})
			capacity.releaseReservation.mockImplementation(() => {
				calls.push('releaseReservation')
				return Promise.resolve()
			})

			const view = await service.cancel('customer-1', 'request-1')

			expect(view.status).toBe('CANCELLED')
			expect(calls).toEqual([
				'transaction',
				'transition:EXPIRED',
				'transaction',
				'transition:CANCELLED',
				'findById',
				'resourcesFor',
				'releaseContractUsage',
				'releaseReservation',
			])
			expect(contracts.releaseContractUsage).toHaveBeenCalledExactlyOnceWith(TX, {
				customerId: 'customer-1',
				productId: 'product-1',
				qty: 2n,
			})
			expect(capacity.releaseReservation).toHaveBeenCalledExactlyOnceWith(TX, [
				{ resourceId: 'resource-cpu', regionId: 'region-1', qty: 4000n },
				{ resourceId: 'resource-memory', regionId: 'region-1', qty: 8192n },
			])
			expect(contracts.commitContractUsage).not.toHaveBeenCalled()
			expect(capacity.commitReservation).not.toHaveBeenCalled()
		})

		it('reports the terminal status when the request is no longer Reserved', async () => {
			const { service, repository, contracts } = await createService()
			repository.transition.mockResolvedValue(false)
			repository.findById.mockResolvedValue(CANCELLED_RECORD)

			await expect(service.cancel('customer-1', 'request-1')).rejects.toMatchObject({
				code: 'TERMINAL_STATE_CONFLICT',
				data: { status: 'CANCELLED' },
			})
			expect(contracts.releaseContractUsage).not.toHaveBeenCalled()
		})
	})

	describe('expireOne', () => {
		it('expires a stale Reservation as SYSTEM and releases it', async () => {
			const { service, calls, repository, contracts, capacity } = await createService()
			repository.transition.mockImplementation((_tx, input) => {
				calls.push(`transition:${input.actor}:${input.toStatus}`)
				return Promise.resolve(true)
			})
			repository.findById.mockImplementation(() => {
				calls.push('findById')
				return Promise.resolve(EXPIRED_RECORD)
			})
			repository.resourcesFor.mockImplementation(() => {
				calls.push('resourcesFor')
				return Promise.resolve(SNAPSHOT)
			})
			contracts.releaseContractUsage.mockImplementation(() => {
				calls.push('releaseContractUsage')
				return Promise.resolve()
			})
			capacity.releaseReservation.mockImplementation(() => {
				calls.push('releaseReservation')
				return Promise.resolve()
			})

			await expect(service.expireOne('request-1')).resolves.toBe(true)

			expect(calls).toEqual([
				'transaction',
				'transition:SYSTEM:EXPIRED',
				'findById',
				'resourcesFor',
				'releaseContractUsage',
				'releaseReservation',
			])
			const [, transitionInput] = repository.transition.mock.calls[0]!
			expect(transitionInput).toMatchObject({
				id: 'request-1',
				toStatus: 'EXPIRED',
				actor: 'SYSTEM',
				requireExpired: true,
			})
			expect(transitionInput.now).toBeInstanceOf(Date)
			expect(transitionInput).not.toHaveProperty('customerId')
		})

		it('returns false without any effect when the guard loses', async () => {
			const { service, repository, contracts, capacity } = await createService()
			repository.transition.mockResolvedValue(false)

			await expect(service.expireOne('request-1')).resolves.toBe(false)
			expect(repository.findById).not.toHaveBeenCalled()
			expect(contracts.releaseContractUsage).not.toHaveBeenCalled()
			expect(capacity.releaseReservation).not.toHaveBeenCalled()
		})
	})

	describe('get', () => {
		it('returns a live Reservation without mutating it', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(LIVE_RECORD)

			const view = await service.get('customer-1', 'request-1')

			expect(view.status).toBe('RESERVED')
			expect(view).not.toHaveProperty('customerId')
			expect(repository.transition).not.toHaveBeenCalled()
		})

		it('does not expire a Rejected request, which has no deadline', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(REJECTED_RECORD)

			const view = await service.get('customer-1', 'request-rejected')

			expect(view.status).toBe('REJECTED')
			expect(repository.transition).not.toHaveBeenCalled()
		})

		it('expires a stale Reservation first and returns the refreshed status', async () => {
			const { service, repository, contracts, capacity } = await createService()
			repository.transition.mockResolvedValue(true)
			repository.findById
				.mockResolvedValueOnce(STALE_RECORD)
				.mockResolvedValueOnce(EXPIRED_RECORD)
				.mockResolvedValue(EXPIRED_RECORD)
			repository.resourcesFor.mockResolvedValue(SNAPSHOT)

			const view = await service.get('customer-1', 'request-1')

			expect(view.status).toBe('EXPIRED')
			expect(repository.transition).toHaveBeenCalledOnce()
			expect(contracts.releaseContractUsage).toHaveBeenCalledOnce()
			expect(capacity.releaseReservation).toHaveBeenCalledOnce()
		})

		it('swallows only a transient expiry failure and still returns the row', async () => {
			const { service, repository, contracts } = await createService()
			repository.transition.mockRejectedValue(deadlockViolation())
			repository.findById.mockResolvedValue(STALE_RECORD)

			const view = await service.get('customer-1', 'request-1')

			expect(view.status).toBe('RESERVED')
			expect(contracts.releaseContractUsage).not.toHaveBeenCalled()
		})

		it('rethrows a non-transient expiry failure', async () => {
			const { service, repository } = await createService()
			const error = new AppException('INTERNAL_ERROR')
			repository.transition.mockRejectedValue(error)
			repository.findById.mockResolvedValue(STALE_RECORD)

			await expect(service.get('customer-1', 'request-1')).rejects.toBe(error)
		})

		it('hides a foreign stale request behind NOT_FOUND without expiring it', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(STALE_RECORD)

			await expect(service.get('customer-2', 'request-1')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
			expect(repository.transition).not.toHaveBeenCalled()
		})

		it('reports NOT_FOUND for an unknown id', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(null)

			await expect(service.get('customer-1', 'missing')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
		})
	})

	describe('list', () => {
		it('delegates the scoped query and strips the internal fields', async () => {
			const { service, repository } = await createService()
			const filters = { status: 'CONFIRMED' as const, productSku: 'sku-1' }
			const pagination = { mode: 'offset' as const, offset: 2, limit: 5 }
			repository.list.mockResolvedValue({
				items: [CONFIRMED_RECORD],
				page: { mode: 'offset', limit: 5, offset: 2, total: 7 },
			})

			const result = await service.list('customer-1', filters, pagination)

			expect(repository.list).toHaveBeenCalledExactlyOnceWith(
				expect.anything(),
				{ customerId: 'customer-1', filters, pagination },
			)
			expect(result.items).toEqual([{
				id: 'request-1',
				status: 'CONFIRMED',
				productSku: 'sku-1',
				regionCode: 'eu-west',
				quantity: 2n,
				expiry: RECORD.expiry,
				reasonCode: null,
				createdAt: NOW,
				updatedAt: NOW,
			}])
			expect(result.items[0]).not.toHaveProperty('customerId')
			expect(result.items[0]).not.toHaveProperty('payloadHash')
			expect(result.page).toEqual({ mode: 'offset', limit: 5, offset: 2, total: 7 })
		})
	})

	describe('events', () => {
		const event: RequestEventView = {
			id: 'event-1',
			fromStatus: null,
			toStatus: 'RESERVED',
			actor: 'CUSTOMER',
			reason: null,
			occurredAt: NOW,
		}

		it('returns the timeline of an owned request', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(RECORD)
			repository.events.mockResolvedValue([event])

			await expect(service.events('customer-1', 'request-1')).resolves.toEqual([event])
			expect(repository.events).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'request-1')
		})

		it('reports NOT_FOUND for a foreign request without reading its log', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(RECORD)

			await expect(service.events('customer-2', 'request-1')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
			expect(repository.events).not.toHaveBeenCalled()
		})

		it('reports NOT_FOUND for an unknown request', async () => {
			const { service, repository } = await createService()
			repository.findById.mockResolvedValue(null)

			await expect(service.events('customer-1', 'missing')).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
			expect(repository.events).not.toHaveBeenCalled()
		})
	})

	describe('effectiveTtlSeconds', () => {
		it.each([
			[undefined, 900],
			[0, 900],
			[-30, 900],
			[60, 60],
			[900, 900],
			[5000, 900],
		])('clamps %s against a default of %s', (requested, expected) => {
			expect(effectiveTtlSeconds(requested, 900)).toBe(expected)
		})
	})

	describe('payloadHash', () => {
		it('is deterministic over the effective terms and differs when a term changes', () => {
			expect(payloadHash('sku-1', 'eu-west', 2n, 900)).toBe(BASE_HASH)
			expect(payloadHash('sku-1', 'eu-west', 2n, 900)).toMatch(/^[0-9a-f]{64}$/)
			expect(payloadHash('sku-1', 'eu-west', 3n, 900)).not.toBe(BASE_HASH)
			expect(payloadHash('sku-1', 'eu-west', 2n, 60)).not.toBe(BASE_HASH)
			expect(payloadHash('sku-2', 'eu-west', 2n, 900)).not.toBe(BASE_HASH)
		})
	})

	describe('isTransientError', () => {
		const clientVersion = '6.19.3'

		function known(code: string, meta?: Record<string, unknown>): Error {
			return new Prisma.PrismaClientKnownRequestError('failure', {
				code,
				clientVersion,
				meta,
			})
		}

		it('retries deadlocks, serialization failures, write conflicts, and connection loss', () => {
			expect(isTransientError(known('40P01'))).toBe(true)
			expect(isTransientError(known('40001'))).toBe(true)
			expect(isTransientError(known('P2034'))).toBe(true)
			expect(isTransientError(known('P1001'))).toBe(true)
			expect(isTransientError(known('P2010', { code: '40P01' }))).toBe(true)
			expect(isTransientError(
				new Prisma.PrismaClientUnknownRequestError('Server has closed the connection.', {
					clientVersion,
				}),
			)).toBe(true)
		})

		it('classifies the real unknown-request deadlock shape as transient', () => {
			expect(isTransientError(deadlockViolation())).toBe(true)
		})

		it('never retries a constraint violation, a domain exception, or an unknown bug', () => {
			expect(isTransientError(known('23514'))).toBe(false)
			expect(isTransientError(known('P2004', { code: '23514' }))).toBe(false)
			expect(isTransientError(
				new Prisma.PrismaClientUnknownRequestError(
					'Error occurred during query execution: PostgresError { code: "23514", '
					+ 'message: "new row for relation \\"capacity\\" violates check constraint" }',
					{ clientVersion },
				),
			)).toBe(false)
			expect(isTransientError(new AppException('INSUFFICIENT_CAPACITY'))).toBe(false)
			expect(isTransientError(new Error('unexpected'))).toBe(false)
			expect(isTransientError(null)).toBe(false)
		})
	})
})
