import { createHash } from 'node:crypto'

import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { ContractsService } from '@/app/contracts/providers/contracts.service'
import { ContractsRepository } from '@/app/contracts/providers/contracts.repository'

import type { Mock } from 'vitest'
import type { Prisma } from '@prisma/client'
import type { CustomerIdentity, CustomerResolver } from '@/lib/guards/types/auth.types'
import type { ContractRow, ContractUsage } from '@/app/contracts/types/contracts.types'

interface ContractsRepositoryMock {
	commit: Mock<(tx: Prisma.TransactionClient, usage: ContractUsage) => Promise<void>>
	findByApiKeyHash: Mock<(apiKeyHash: string) => Promise<CustomerIdentity | null>>
	release: Mock<(tx: Prisma.TransactionClient, usage: ContractUsage) => Promise<void>>
	reserve: Mock<(tx: Prisma.TransactionClient, usage: ContractUsage) => Promise<ContractRow>>
}

interface QuotaDelegateMock {
	findUnique: ReturnType<typeof vi.fn>
	updateMany: ReturnType<typeof vi.fn>
}

interface QuotaPrismaMock {
	quota: QuotaDelegateMock
}

const USAGE: ContractUsage = { customerId: 'customer-1', productId: 'product-1', qty: 5n }

const RAW_KEY = 'raw-api-key-value'
const API_KEY_HASH = createHash('sha256').update(RAW_KEY).digest('hex')

const CUSTOMER: CustomerIdentity = { id: 'customer-1', name: 'Acme' }

async function createService(): Promise<{
	service: ContractsService
	repository: ContractsRepositoryMock
}> {
	const repository: ContractsRepositoryMock = {
		commit: vi.fn(),
		findByApiKeyHash: vi.fn(),
		release: vi.fn(),
		reserve: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ContractsService,
			{ provide: ContractsRepository, useValue: repository },
		],
	}).compile()

	return { service: moduleRef.get(ContractsService), repository }
}

async function createServiceWithRepository(): Promise<{
	service: ContractsService
	prisma: QuotaPrismaMock
}> {
	const prisma: QuotaPrismaMock = {
		quota: { findUnique: vi.fn(), updateMany: vi.fn() },
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ContractsService,
			ContractsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { service: moduleRef.get(ContractsService), prisma }
}

function transaction(): Prisma.TransactionClient {
	return {} as unknown as Prisma.TransactionClient
}

function transactionOf(prisma: QuotaPrismaMock): Prisma.TransactionClient {
	return prisma as unknown as Prisma.TransactionClient
}

describe('ContractsService', () => {
	it('authenticates by the exact SHA-256 hex digest, never the raw key', async () => {
		const { service, repository } = await createService()
		repository.findByApiKeyHash.mockResolvedValue(CUSTOMER)

		await expect(service.authenticate(RAW_KEY)).resolves.toEqual(CUSTOMER)

		expect(API_KEY_HASH).toHaveLength(64)
		expect(repository.findByApiKeyHash).toHaveBeenCalledExactlyOnceWith(API_KEY_HASH)
		expect(repository.findByApiKeyHash).not.toHaveBeenCalledWith(RAW_KEY)
	})

	it('returns null for an unknown API key', async () => {
		const { service, repository } = await createService()
		repository.findByApiKeyHash.mockResolvedValue(null)

		await expect(service.authenticate(RAW_KEY)).resolves.toBeNull()
		expect(repository.findByApiKeyHash).toHaveBeenCalledWith(API_KEY_HASH)
	})

	it('resolves a pre-hashed key unchanged through the guard seam', async () => {
		const { service, repository } = await createService()
		repository.findByApiKeyHash.mockResolvedValue(CUSTOMER)

		await expect(service.resolveByApiKeyHash(API_KEY_HASH)).resolves.toEqual(CUSTOMER)
		expect(repository.findByApiKeyHash).toHaveBeenCalledExactlyOnceWith(API_KEY_HASH)
	})

	it('reserves on the caller transaction and returns the locked snapshot', async () => {
		const { service, repository } = await createService()
		const tx = transaction()
		const row: ContractRow = {
			ceiling: 10n,
			maxPerCustomer: 3,
			reserved: 5n,
			allocated: 2n,
		}
		repository.reserve.mockResolvedValue(row)

		await expect(service.reserveContract(tx, USAGE)).resolves.toEqual(row)
		expect(repository.reserve).toHaveBeenCalledExactlyOnceWith(tx, USAGE)
	})

	it('commits contract usage on the caller transaction', async () => {
		const { service, repository } = await createService()
		const tx = transaction()

		await service.commitContractUsage(tx, USAGE)

		expect(repository.commit).toHaveBeenCalledExactlyOnceWith(tx, USAGE)
	})

	it('releases contract usage on the caller transaction', async () => {
		const { service, repository } = await createService()
		const tx = transaction()

		await service.releaseContractUsage(tx, USAGE)

		expect(repository.release).toHaveBeenCalledExactlyOnceWith(tx, USAGE)
	})

	it('accepts a reservation below the ceiling and returns gate-4 data', async () => {
		const { service, prisma } = await createServiceWithRepository()
		const row = { ceiling: 10n, maxPerCustomer: 3, reserved: 5n, allocated: 2n }
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue(row)

		await expect(service.reserveContract(transactionOf(prisma), USAGE)).resolves.toEqual(row)
	})

	it('accepts a reservation landing exactly on the ceiling', async () => {
		const { service, prisma } = await createServiceWithRepository()
		const row = { ceiling: 10n, maxPerCustomer: null, reserved: 10n, allocated: 0n }
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue(row)

		await expect(service.reserveContract(transactionOf(prisma), USAGE)).resolves.toEqual(row)
	})

	it('rejects a reservation over the ceiling with QUOTA_CEILING_EXCEEDED', async () => {
		const { service, prisma } = await createServiceWithRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue({
			ceiling: 10n,
			maxPerCustomer: 2,
			reserved: 8n,
			allocated: 3n,
		})

		await expect(service.reserveContract(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'QUOTA_CEILING_EXCEEDED' })
	})

	it('propagates NO_QUOTA_ROW when the contract row is missing', async () => {
		const { service, prisma } = await createServiceWithRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 0 })

		await expect(service.reserveContract(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'NO_QUOTA_ROW' })
	})

	it('grandfathers existing usage above a lowered ceiling on commit', async () => {
		const { service, prisma } = await createServiceWithRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })

		// reserved 7 + allocated 2 = 9, ceiling lowered to 3.
		await expect(service.commitContractUsage(transactionOf(prisma), USAGE)).resolves.toBeUndefined()

		expect(prisma.quota.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: { customerId: 'customer-1', productId: 'product-1' },
			data: {
				reserved: { decrement: 5n },
				allocated: { increment: 5n },
			},
		})
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('grandfathers existing usage above a lowered ceiling on release', async () => {
		const { service, prisma } = await createServiceWithRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })

		// reserved 7 + allocated 2 = 9, ceiling lowered to 3.
		await expect(service.releaseContractUsage(transactionOf(prisma), USAGE)).resolves.toBeUndefined()

		expect(prisma.quota.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: { customerId: 'customer-1', productId: 'product-1' },
			data: { reserved: { decrement: 5n } },
		})
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('checks a new reservation on a grandfather row against the lowered ceiling', async () => {
		const { service, prisma } = await createServiceWithRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue({
			ceiling: 3n,
			maxPerCustomer: 1,
			reserved: 7n,
			allocated: 2n,
		})

		await expect(service.reserveContract(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'QUOTA_CEILING_EXCEEDED' })
	})
})

describe('ContractsModule wiring', () => {
	it('registers ContractsService as the CUSTOMER_RESOLVER seam', async () => {
		const prisma = { customer: { findUnique: vi.fn() } }
		const moduleRef = await Test.createTestingModule({
			imports: [PrismaModule, ContractsModule],
		})
			.overrideProvider(PrismaService)
			.useValue(prisma)
			.compile()

		const resolver = moduleRef.get<CustomerResolver>(CUSTOMER_RESOLVER)

		expect(moduleRef.get(CUSTOMER_RESOLVER)).toBe(moduleRef.get(ContractsService))

		prisma.customer.findUnique.mockResolvedValue(CUSTOMER)
		await expect(resolver.resolveByApiKeyHash(API_KEY_HASH)).resolves.toEqual(CUSTOMER)
		expect(prisma.customer.findUnique).toHaveBeenCalledExactlyOnceWith({
			where: { apiKeyHash: API_KEY_HASH },
			select: { id: true, name: true },
		})
	})
})
