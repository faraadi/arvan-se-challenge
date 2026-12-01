import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { RegionsRepository } from '@/app/catalog/regions/providers/regions.repository'

interface RegionDelegateMock {
	findMany: ReturnType<typeof vi.fn>
	findUnique: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	region: RegionDelegateMock
}

async function createRepository(): Promise<{
	repository: RegionsRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		region: {
			findMany: vi.fn(),
			findUnique: vi.fn(),
		},
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			RegionsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(RegionsRepository), prisma }
}

describe('RegionsRepository', () => {
	it('queries only active regions, ordered by code', async () => {
		const { repository, prisma } = await createRepository()
		const regions = [{ id: 'region-1', code: 'eu-west', name: 'EU West' }]
		prisma.region.findMany.mockResolvedValue(regions)

		const result = await repository.findActive()

		expect(prisma.region.findMany).toHaveBeenCalledWith({
			where: { isActive: true },
			orderBy: { code: 'asc' },
			select: { id: true, code: true, name: true },
		})
		expect(result).toEqual(regions)
	})

	it('looks a region up by its unique code', async () => {
		const { repository, prisma } = await createRepository()
		const region = { id: 'region-1', code: 'eu-west', name: 'EU West' }
		prisma.region.findUnique.mockResolvedValue(region)

		const result = await repository.findByCode('eu-west')

		expect(prisma.region.findUnique).toHaveBeenCalledWith({
			where: { code: 'eu-west' },
			select: { id: true, code: true, name: true },
		})
		expect(result).toEqual(region)
	})

	it('returns null when the code does not exist', async () => {
		const { repository, prisma } = await createRepository()
		prisma.region.findUnique.mockResolvedValue(null)

		await expect(repository.findByCode('unknown')).resolves.toBeNull()
	})
})
