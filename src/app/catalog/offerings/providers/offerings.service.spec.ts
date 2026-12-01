import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { OfferingsService } from '@/app/catalog/offerings/providers/offerings.service'
import { OfferingsRepository } from '@/app/catalog/offerings/providers/offerings.repository'

interface OfferingsRepositoryMock {
	exists: ReturnType<typeof vi.fn>
}

async function createService(): Promise<{
	service: OfferingsService
	repository: OfferingsRepositoryMock
}> {
	const repository: OfferingsRepositoryMock = {
		exists: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			OfferingsService,
			{ provide: OfferingsRepository, useValue: repository },
		],
	}).compile()

	return { service: moduleRef.get(OfferingsService), repository }
}

describe('OfferingsService', () => {
	it('reports that an offering exists', async () => {
		const { service, repository } = await createService()
		repository.exists.mockResolvedValue(true)

		await expect(
			service.offeringExists('product-1', 'region-1'),
		).resolves.toBe(true)
		expect(repository.exists).toHaveBeenCalledWith({
			productId: 'product-1',
			regionId: 'region-1',
		})
	})

	it('reports that an offering does not exist', async () => {
		const { service, repository } = await createService()
		repository.exists.mockResolvedValue(false)

		await expect(
			service.offeringExists('product-1', 'region-2'),
		).resolves.toBe(false)
	})
})
