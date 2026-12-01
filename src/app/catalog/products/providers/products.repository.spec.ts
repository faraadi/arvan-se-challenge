import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { ProductsRepository } from '@/app/catalog/products/providers/products.repository'

interface ProductDelegateMock {
	findMany: ReturnType<typeof vi.fn>
	findUnique: ReturnType<typeof vi.fn>
}

interface PrismaMock {
	product: ProductDelegateMock
}

async function createRepository(): Promise<{
	repository: ProductsRepository
	prisma: PrismaMock
}> {
	const prisma: PrismaMock = {
		product: {
			findMany: vi.fn(),
			findUnique: vi.fn(),
		},
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ProductsRepository,
			{ provide: PrismaService, useValue: prisma },
		],
	}).compile()

	return { repository: moduleRef.get(ProductsRepository), prisma }
}

describe('ProductsRepository', () => {
	it('loads active products offered in the region, bundle lines included', async () => {
		const { repository, prisma } = await createRepository()
		prisma.product.findMany.mockResolvedValue([])

		await repository.findActiveByRegion('region-1')

		expect(prisma.product.findMany).toHaveBeenCalledWith({
			where: {
				isActive: true,
				offerings: { some: { regionId: 'region-1' } },
			},
			orderBy: { sku: 'asc' },
			include: { resources: { orderBy: { resourceId: 'asc' } } },
		})
	})

	it('loads a product by SKU regardless of its active flag', async () => {
		const { repository, prisma } = await createRepository()
		prisma.product.findUnique.mockResolvedValue(null)

		await expect(repository.findBySku('vm-s')).resolves.toBeNull()
		expect(prisma.product.findUnique).toHaveBeenCalledWith({
			where: { sku: 'vm-s' },
			include: { resources: { orderBy: { resourceId: 'asc' } } },
		})
	})
})
