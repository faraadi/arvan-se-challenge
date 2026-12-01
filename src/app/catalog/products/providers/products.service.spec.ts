import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { AppException } from '@/lib/utils/app.exception'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ProductsRepository } from '@/app/catalog/products/providers/products.repository'

interface ProductsRepositoryMock {
	findActiveByRegion: ReturnType<typeof vi.fn>
	findBySku: ReturnType<typeof vi.fn>
}

interface RegionsServiceMock {
	getRegionByCode: ReturnType<typeof vi.fn>
}

interface Context {
	service: ProductsService
	products: ProductsRepositoryMock
	regions: RegionsServiceMock
}

async function createService(): Promise<Context> {
	const products: ProductsRepositoryMock = {
		findActiveByRegion: vi.fn(),
		findBySku: vi.fn(),
	}
	const regions: RegionsServiceMock = {
		getRegionByCode: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		providers: [
			ProductsService,
			{ provide: ProductsRepository, useValue: products },
			{ provide: RegionsService, useValue: regions },
		],
	}).compile()

	return { service: moduleRef.get(ProductsService), products, regions }
}

describe('ProductsService', () => {
	it('resolves the region and lists its active offerings with mapped bundles', async () => {
		const { service, products, regions } = await createService()
		regions.getRegionByCode.mockResolvedValue({
			id: 'region-1',
			code: 'eu-west',
			name: 'EU West',
		})
		products.findActiveByRegion.mockResolvedValue([
			{
				id: 'product-1',
				sku: 'vm-s',
				name: 'VM Small',
				isActive: true,
				increment: 1n,
				maxPerRequest: 10n,
				resources: [
					{
						id: 'line-1',
						productId: 'product-1',
						resourceId: 'cpu',
						quantityPerUnit: 2000n,
					},
					{
						id: 'line-2',
						productId: 'product-1',
						resourceId: 'ram',
						quantityPerUnit: 4096n,
					},
				],
			},
		])

		const result = await service.listProducts('eu-west')

		expect(regions.getRegionByCode).toHaveBeenCalledWith('eu-west')
		expect(products.findActiveByRegion).toHaveBeenCalledWith('region-1')
		expect(result).toEqual([
			{
				id: 'product-1',
				sku: 'vm-s',
				name: 'VM Small',
				isActive: true,
				increment: 1n,
				maxPerRequest: 10n,
				resources: [
					{ resourceId: 'cpu', quantityPerUnit: 2000n },
					{ resourceId: 'ram', quantityPerUnit: 4096n },
				],
			},
		])
	})

	it('propagates UNKNOWN_REGION without querying products', async () => {
		const { service, products, regions } = await createService()
		regions.getRegionByCode.mockRejectedValue(
			new AppException('UNKNOWN_REGION'),
		)

		await expect(service.listProducts('unknown')).rejects.toMatchObject({
			code: 'UNKNOWN_REGION',
		})
		expect(products.findActiveByRegion).not.toHaveBeenCalled()
	})

	it('loads a product with its bundle, including inactive products', async () => {
		const { service, products } = await createService()
		products.findBySku.mockResolvedValue({
			id: 'product-1',
			sku: 'vm-s',
			name: 'VM Small',
			isActive: false,
			increment: 2n,
			maxPerRequest: 8n,
			resources: [
				{
					id: 'line-1',
					productId: 'product-1',
					resourceId: 'cpu',
					quantityPerUnit: 2000n,
				},
			],
		})

		const result = await service.getProductWithBundle('vm-s')

		expect(products.findBySku).toHaveBeenCalledWith('vm-s')
		expect(result).toEqual({
			id: 'product-1',
			sku: 'vm-s',
			name: 'VM Small',
			isActive: false,
			increment: 2n,
			maxPerRequest: 8n,
			resources: [{ resourceId: 'cpu', quantityPerUnit: 2000n }],
		})
	})

	it('throws UNKNOWN_PRODUCT when the SKU has no row', async () => {
		const { service, products } = await createService()
		products.findBySku.mockResolvedValue(null)

		const outcome = service.getProductWithBundle('missing')

		await expect(outcome).rejects.toBeInstanceOf(AppException)
		await expect(outcome).rejects.toMatchObject({ code: 'UNKNOWN_PRODUCT' })
	})
})
