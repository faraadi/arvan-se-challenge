import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { AppException } from '@/lib/utils/app.exception'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RegionsRepository } from '@/app/catalog/regions/providers/regions.repository'

interface RegionsRepositoryMock {
	findActive: ReturnType<typeof vi.fn>
	findByCode: ReturnType<typeof vi.fn>
}

async function createService(): Promise<{
	service: RegionsService
	repository: RegionsRepositoryMock
}> {
	const repository: RegionsRepositoryMock = {
		findActive: vi.fn(),
		findByCode: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			RegionsService,
			{ provide: RegionsRepository, useValue: repository },
		],
	}).compile()

	return { service: moduleRef.get(RegionsService), repository }
}

describe('RegionsService', () => {
	it('lists the active regions from the repository', async () => {
		const { service, repository } = await createService()
		const regions = [{ id: 'region-1', code: 'eu-west', name: 'EU West' }]
		repository.findActive.mockResolvedValue(regions)

		await expect(service.listRegions()).resolves.toEqual(regions)
		expect(repository.findActive).toHaveBeenCalledWith()
	})

	it('resolves a region by code', async () => {
		const { service, repository } = await createService()
		const region = { id: 'region-1', code: 'eu-west', name: 'EU West' }
		repository.findByCode.mockResolvedValue(region)

		await expect(service.getRegionByCode('eu-west')).resolves.toEqual(region)
		expect(repository.findByCode).toHaveBeenCalledWith('eu-west')
	})

	it('throws UNKNOWN_REGION when the code has no row', async () => {
		const { service, repository } = await createService()
		repository.findByCode.mockResolvedValue(null)

		const outcome = service.getRegionByCode('unknown')

		await expect(outcome).rejects.toBeInstanceOf(AppException)
		await expect(outcome).rejects.toMatchObject({ code: 'UNKNOWN_REGION' })
	})
})
