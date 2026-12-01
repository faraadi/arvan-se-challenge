import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { ResourcesRepository } from '@/app/catalog/resources/providers/resources.repository'

interface ResourceDelegateMock {
	findMany: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	resource: ResourceDelegateMock
}

async function createRepository(): Promise<{
	repository: ResourcesRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		resource: {
			findMany: vi.fn(),
		},
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ResourcesRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(ResourcesRepository), prisma }
}

describe('ResourcesRepository', () => {
	it('loads every resource ordered by code with its base unit', async () => {
		const { repository, prisma } = await createRepository()
		const resources = [
			{ id: 'resource-1', code: 'cpu', name: 'CPU', baseUnit: 'millicore' },
			{ id: 'resource-2', code: 'ram', name: 'Memory', baseUnit: 'mib' },
		]
		prisma.resource.findMany.mockResolvedValue(resources)

		const result = await repository.findAll()

		expect(prisma.resource.findMany).toHaveBeenCalledWith({
			orderBy: { code: 'asc' },
			select: { id: true, code: true, name: true, baseUnit: true },
		})
		expect(result).toEqual(resources)
	})
})
