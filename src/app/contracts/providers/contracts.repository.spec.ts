import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { ContractsRepository } from '@/app/contracts/providers/contracts.repository'

import type { Prisma } from '@prisma/client'

interface CustomerDelegateMock {
	findUnique: ReturnType<typeof vi.fn>
}

interface QuotaDelegateMock {
	findUnique: ReturnType<typeof vi.fn>
	updateMany: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	customer: CustomerDelegateMock
	quota: QuotaDelegateMock
}

const USAGE = { customerId: 'customer-1', productId: 'product-1', qty: 5n }

const KEY = { customerId: 'customer-1', productId: 'product-1' }

const API_KEY_HASH = 'a'.repeat(64)

async function createRepository(): Promise<{
	repository: ContractsRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		customer: { findUnique: vi.fn() },
		quota: { findUnique: vi.fn(), updateMany: vi.fn() },
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ContractsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(ContractsRepository), prisma }
}

function transactionOf(prisma: PrismaMock): Prisma.TransactionClient {
	return prisma as unknown as Prisma.TransactionClient
}

describe('ContractsRepository', () => {
	it('looks a customer up by hash, projecting only the public view', async () => {
		const { repository, prisma } = await createRepository()
		const customer = { id: 'customer-1', name: 'Acme' }
		prisma.customer.findUnique.mockResolvedValue(customer)

		await expect(repository.findByApiKeyHash(API_KEY_HASH)).resolves.toEqual(customer)
		expect(prisma.customer.findUnique).toHaveBeenCalledExactlyOnceWith({
			where: { apiKeyHash: API_KEY_HASH },
			select: { id: true, name: true },
		})
	})

	it('returns null for an unknown API key hash', async () => {
		const { repository, prisma } = await createRepository()
		prisma.customer.findUnique.mockResolvedValue(null)

		await expect(repository.findByApiKeyHash(API_KEY_HASH)).resolves.toBeNull()
	})

	it('reserves by incrementing `reserved`, then returns the verified snapshot', async () => {
		const { repository, prisma } = await createRepository()
		const row = { ceiling: 10n, maxPerCustomer: 3, reserved: 5n, allocated: 2n }
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue(row)

		await expect(repository.reserve(transactionOf(prisma), USAGE)).resolves.toEqual(row)

		expect(prisma.quota.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: KEY,
			data: { reserved: { increment: 5n } },
		})
		expect(prisma.quota.findUnique).toHaveBeenCalledExactlyOnceWith({
			where: { customerId_productId: KEY },
			select: {
				ceiling: true,
				maxPerCustomer: true,
				reserved: true,
				allocated: true,
			},
		})
		expect(prisma.quota.updateMany.mock.invocationCallOrder[0]!)
			.toBeLessThan(prisma.quota.findUnique.mock.invocationCallOrder[0]!)
	})

	it('throws NO_QUOTA_ROW when no contract row was incremented', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.reserve(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'NO_QUOTA_ROW' })
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('throws NO_QUOTA_ROW when the read-back row is gone', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue(null)

		await expect(repository.reserve(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'NO_QUOTA_ROW' })
	})

	it('accepts a reservation that lands exactly on the ceiling', async () => {
		const { repository, prisma } = await createRepository()
		const row = { ceiling: 10n, maxPerCustomer: null, reserved: 10n, allocated: 0n }
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue(row)

		await expect(repository.reserve(transactionOf(prisma), USAGE)).resolves.toEqual(row)
	})

	it('throws QUOTA_CEILING_EXCEEDED when the read-back exceeds the ceiling', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })
		prisma.quota.findUnique.mockResolvedValue({
			ceiling: 10n,
			maxPerCustomer: 2,
			reserved: 11n,
			allocated: 0n,
		})

		await expect(repository.reserve(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'QUOTA_CEILING_EXCEEDED' })
	})

	it('propagates a Prisma error unchanged', async () => {
		const { repository, prisma } = await createRepository()
		const error = Object.assign(new Error('connection lost'), { code: 'P1001' })
		prisma.quota.updateMany.mockRejectedValue(error)

		await expect(repository.reserve(transactionOf(prisma), USAGE)).rejects.toBe(error)
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('commits by decrementing `reserved` and incrementing `allocated`, without a read-back', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })

		await repository.commit(transactionOf(prisma), USAGE)

		expect(prisma.quota.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: KEY,
			data: {
				reserved: { decrement: 5n },
				allocated: { increment: 5n },
			},
		})
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('throws NO_QUOTA_ROW when commit matches no contract row', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.commit(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'NO_QUOTA_ROW' })
	})

	it('releases by decrementing `reserved` only, without a read-back', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 1 })

		await repository.release(transactionOf(prisma), USAGE)

		expect(prisma.quota.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: KEY,
			data: { reserved: { decrement: 5n } },
		})
		expect(prisma.quota.findUnique).not.toHaveBeenCalled()
	})

	it('throws NO_QUOTA_ROW when release matches no contract row', async () => {
		const { repository, prisma } = await createRepository()
		prisma.quota.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.release(transactionOf(prisma), USAGE))
			.rejects.toMatchObject({ code: 'NO_QUOTA_ROW' })
	})
})
