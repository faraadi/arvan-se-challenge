import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { ResourcesService } from '@/app/catalog/resources/providers/resources.service'
import { ResourcesRepository } from '@/app/catalog/resources/providers/resources.repository'

interface ResourcesRepositoryMock {
	findAll: ReturnType<typeof vi.fn>
}

async function createService(): Promise<{
	service: ResourcesService
	repository: ResourcesRepositoryMock
}> {
	const repository: ResourcesRepositoryMock = {
		findAll: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ResourcesService,
			{ provide: ResourcesRepository, useValue: repository },
		],
	}).compile()

	return { service: moduleRef.get(ResourcesService), repository }
}

describe('ResourcesService', () => {
	it('lists the catalog resources', async () => {
		const { service, repository } = await createService()
		const resources = [
			{ id: 'resource-1', code: 'cpu', name: 'CPU', baseUnit: 'millicore' },
		]
		repository.findAll.mockResolvedValue(resources)

		await expect(service.listResources()).resolves.toEqual(resources)
		expect(repository.findAll).toHaveBeenCalledWith()
	})
})
