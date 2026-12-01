import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { OfferingsRepository } from '@/app/catalog/offerings/providers/offerings.repository'

interface ProductOfferingDelegateMock {
	count: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	productOffering: ProductOfferingDelegateMock
}

async function createRepository(): Promise<{
	repository: OfferingsRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		productOffering: {
			count: vi.fn(),
		},
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			OfferingsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(OfferingsRepository), prisma }
}

describe('OfferingsRepository', () => {
	it('reports true when the (product, region) offering row exists', async () => {
		const { repository, prisma } = await createRepository()
		prisma.productOffering.count.mockResolvedValue(1)

		await expect(
			repository.exists({ productId: 'product-1', regionId: 'region-1' }),
		).resolves.toBe(true)
		expect(prisma.productOffering.count).toHaveBeenCalledWith({
			where: { productId: 'product-1', regionId: 'region-1' },
		})
	})

	it('reports false when the count is zero', async () => {
		const { repository, prisma } = await createRepository()
		prisma.productOffering.count.mockResolvedValue(0)

		await expect(
			repository.exists({ productId: 'product-1', regionId: 'region-2' }),
		).resolves.toBe(false)
	})
})
