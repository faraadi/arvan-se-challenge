import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { CapacityRepository } from '@/app/capacity/providers/capacity.repository'

import type { Prisma } from '@prisma/client'

interface CapacityDelegateMock {
	count: ReturnType<typeof vi.fn>
	findMany: ReturnType<typeof vi.fn>
	findUnique: ReturnType<typeof vi.fn>
	updateMany: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	capacity: CapacityDelegateMock
}

const ITEM = { resourceId: 'resource-1', regionId: 'region-1', qty: 5n }

async function createRepository(): Promise<{
	repository: CapacityRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		capacity: {
			count: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			updateMany: vi.fn(),
		},
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			CapacityRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(CapacityRepository), prisma }
}

function transactionOf(prisma: PrismaMock): Prisma.TransactionClient {
	return prisma as unknown as Prisma.TransactionClient
}

describe('CapacityRepository', () => {
	it('reserves by incrementing `reserved`, then reads the row back', async () => {
		const { repository, prisma } = await createRepository()
		const tx = transactionOf(prisma)
		prisma.capacity.updateMany.mockResolvedValue({ count: 1 })
		prisma.capacity.findUnique.mockResolvedValue({
			total: 10n,
			reserved: 5n,
			allocated: 2n,
		})

		await repository.reserve(tx, ITEM)

		expect(prisma.capacity.updateMany).toHaveBeenCalledWith({
			where: { resourceId: 'resource-1', regionId: 'region-1' },
			data: { reserved: { increment: 5n } },
		})
		expect(prisma.capacity.findUnique).toHaveBeenCalledWith({
			where: {
				resourceId_regionId: {
					resourceId: 'resource-1',
					regionId: 'region-1',
				},
			},
			select: { total: true, reserved: true, allocated: true },
		})
		expect(prisma.capacity.updateMany.mock.invocationCallOrder[0]!)
			.toBeLessThan(prisma.capacity.findUnique.mock.invocationCallOrder[0]!)
	})

	it('throws CAPACITY_POOL_MISSING when no pool row was incremented', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.reserve(transactionOf(prisma), ITEM))
			.rejects.toMatchObject({ code: 'CAPACITY_POOL_MISSING' })
		expect(prisma.capacity.findUnique).not.toHaveBeenCalled()
	})

	it('throws CAPACITY_POOL_MISSING when the read-back row is gone', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 1 })
		prisma.capacity.findUnique.mockResolvedValue(null)

		await expect(repository.reserve(transactionOf(prisma), ITEM))
			.rejects.toMatchObject({ code: 'CAPACITY_POOL_MISSING' })
	})

	it.each([
		['reserved is negative', { total: 10n, reserved: -1n, allocated: 0n }],
		['allocated is negative', { total: 10n, reserved: 0n, allocated: -1n }],
		['usage exceeds total', { total: 10n, reserved: 6n, allocated: 6n }],
	])('throws INTERNAL_ERROR when %s in the read-back', async (_case, row) => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 1 })
		prisma.capacity.findUnique.mockResolvedValue(row)

		await expect(repository.reserve(transactionOf(prisma), ITEM))
			.rejects.toMatchObject({ code: 'INTERNAL_ERROR' })
	})

	it('propagates a Prisma constraint error unchanged', async () => {
		const { repository, prisma } = await createRepository()
		const error = Object.assign(new Error('constraint failed'), { code: 'P2004' })
		prisma.capacity.updateMany.mockRejectedValue(error)

		await expect(repository.reserve(transactionOf(prisma), ITEM)).rejects.toBe(error)
		expect(prisma.capacity.findUnique).not.toHaveBeenCalled()
	})

	it('commits by decrementing `reserved` and incrementing `allocated`', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 1 })

		await repository.commit(transactionOf(prisma), ITEM)

		expect(prisma.capacity.updateMany).toHaveBeenCalledWith({
			where: { resourceId: 'resource-1', regionId: 'region-1' },
			data: {
				reserved: { decrement: 5n },
				allocated: { increment: 5n },
			},
		})
		expect(prisma.capacity.findUnique).not.toHaveBeenCalled()
	})

	it('throws CAPACITY_POOL_MISSING when commit matches no pool', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.commit(transactionOf(prisma), ITEM))
			.rejects.toMatchObject({ code: 'CAPACITY_POOL_MISSING' })
	})

	it('releases by decrementing `reserved` only', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 1 })

		await repository.release(transactionOf(prisma), ITEM)

		expect(prisma.capacity.updateMany).toHaveBeenCalledWith({
			where: { resourceId: 'resource-1', regionId: 'region-1' },
			data: { reserved: { decrement: 5n } },
		})
		expect(prisma.capacity.findUnique).not.toHaveBeenCalled()
	})

	it('throws CAPACITY_POOL_MISSING when release matches no pool', async () => {
		const { repository, prisma } = await createRepository()
		prisma.capacity.updateMany.mockResolvedValue({ count: 0 })

		await expect(repository.release(transactionOf(prisma), ITEM))
			.rejects.toMatchObject({ code: 'CAPACITY_POOL_MISSING' })
	})

	it('counts the matching pools in one OR query', async () => {
		const { repository, prisma } = await createRepository()
		const keys = [
			{ resourceId: 'resource-1', regionId: 'region-1' },
			{ resourceId: 'resource-2', regionId: 'region-1' },
		]
		prisma.capacity.count.mockResolvedValue(2)

		await expect(repository.countPools(keys)).resolves.toBe(2)
		expect(prisma.capacity.count).toHaveBeenCalledWith({
			where: {
				OR: [
					{ resourceId: 'resource-1', regionId: 'region-1' },
					{ resourceId: 'resource-2', regionId: 'region-1' },
				],
			},
		})
	})

	it('reads one region of capacity rows without relation includes', async () => {
		const { repository, prisma } = await createRepository()
		const rows = [
			{ resourceId: 'resource-1', total: 10n, reserved: 2n, allocated: 1n },
		]
		prisma.capacity.findMany.mockResolvedValue(rows)

		await expect(repository.findByRegion('region-1')).resolves.toEqual(rows)
		expect(prisma.capacity.findMany).toHaveBeenCalledWith({
			where: { regionId: 'region-1' },
			select: {
				resourceId: true,
				total: true,
				reserved: true,
				allocated: true,
			},
		})
	})
})
