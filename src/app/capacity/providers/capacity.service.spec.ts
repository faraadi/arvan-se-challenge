import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { CapacityRepository } from '@/app/capacity/providers/capacity.repository'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ResourcesService } from '@/app/catalog/resources/providers/resources.service'

import type { Mock } from 'vitest'
import type { Prisma } from '@prisma/client'
import type { RegionView } from '@/app/catalog/regions/types/region.types'
import type { ProductView } from '@/app/catalog/products/types/product.types'
import type { ResourceView } from '@/app/catalog/resources/types/resource.types'
import type {
	CapacityPoolKey,
	CapacityRow,
	ReservationItem,
} from '@/app/capacity/types/capacity.types'

interface CapacityRepositoryMock {
	commit: Mock<(tx: Prisma.TransactionClient, item: ReservationItem) => Promise<void>>
	countPools: Mock<(keys: CapacityPoolKey[]) => Promise<number>>
	findByRegion: Mock<(regionId: string) => Promise<CapacityRow[]>>
	release: Mock<(tx: Prisma.TransactionClient, item: ReservationItem) => Promise<void>>
	reserve: Mock<(tx: Prisma.TransactionClient, item: ReservationItem) => Promise<void>>
}

interface RegionsServiceMock {
	getRegionByCode: Mock<(code: string) => Promise<RegionView>>
}

interface ResourcesServiceMock {
	listResources: Mock<() => Promise<ResourceView[]>>
}

interface ProductsServiceMock {
	listProducts: Mock<(regionCode: string) => Promise<ProductView[]>>
}

const ITEMS: ReservationItem[] = [
	{ resourceId: 'res-b', regionId: 'region-1', qty: 1n },
	{ resourceId: 'res-a', regionId: 'region-2', qty: 2n },
	{ resourceId: 'res-a', regionId: 'region-1', qty: 3n },
]

const CANONICAL_ORDER = ['res-a@region-1', 'res-a@region-2', 'res-b@region-1']

const REGION: RegionView = { id: 'region-1', code: 'eu-west', name: 'EU West' }
const CPU: ResourceView = { id: 'resource-cpu', code: 'cpu', name: 'CPU', baseUnit: 'millicore' }
const MEMORY: ResourceView = {
	id: 'resource-memory',
	code: 'memory',
	name: 'Memory',
	baseUnit: 'mib',
}
const STORAGE: ResourceView = {
	id: 'resource-storage',
	code: 'storage',
	name: 'Storage',
	baseUnit: 'gib',
}

async function createService(): Promise<{
	service: CapacityService
	repository: CapacityRepositoryMock
	regions: RegionsServiceMock
	resources: ResourcesServiceMock
	products: ProductsServiceMock
}> {
	const repository: CapacityRepositoryMock = {
		commit: vi.fn(),
		countPools: vi.fn(),
		findByRegion: vi.fn(),
		release: vi.fn(),
		reserve: vi.fn(),
	}
	const regions: RegionsServiceMock = { getRegionByCode: vi.fn() }
	const resources: ResourcesServiceMock = { listResources: vi.fn() }
	const products: ProductsServiceMock = { listProducts: vi.fn() }

	const moduleRef = await Test.createTestingModule({
		providers: [
			CapacityService,
			{ provide: CapacityRepository, useValue: repository },
			{ provide: RegionsService, useValue: regions },
			{ provide: ResourcesService, useValue: resources },
			{ provide: ProductsService, useValue: products },
		],
	}).compile()

	return { service: moduleRef.get(CapacityService), repository, regions, resources, products }
}

function transaction(): Prisma.TransactionClient {
	return {} as unknown as Prisma.TransactionClient
}

function callOrder(
	calls: [Prisma.TransactionClient, ReservationItem][],
): string[] {
	return calls.map(([, item]) => `${item.resourceId}@${item.regionId}`)
}

function makeProduct(resources: ProductView['resources']): ProductView {
	return {
		id: 'product-1',
		sku: 'vm-small',
		name: 'VM Small',
		isActive: true,
		increment: 1n,
		maxPerRequest: 10n,
		resources,
	}
}

describe('CapacityService', () => {
	it('reserves bundle items in canonical (resource, region) order', async () => {
		const { service, repository } = await createService()
		const tx = transaction()

		await service.reserveBundle(tx, ITEMS)

		expect(callOrder(repository.reserve.mock.calls)).toEqual(CANONICAL_ORDER)
		expect(repository.reserve).toHaveBeenNthCalledWith(1, tx, ITEMS[2])
		expect(repository.reserve).toHaveBeenNthCalledWith(2, tx, ITEMS[1])
		expect(repository.reserve).toHaveBeenNthCalledWith(3, tx, ITEMS[0])
		expect(ITEMS.map(item => item.resourceId)).toEqual(['res-b', 'res-a', 'res-a'])
	})

	it('handles identical pool keys in canonical order', async () => {
		const { service, repository } = await createService()
		const tx = transaction()
		const items: ReservationItem[] = [
			{ resourceId: 'res-a', regionId: 'region-1', qty: 1n },
			{ resourceId: 'res-a', regionId: 'region-1', qty: 2n },
		]

		await service.reserveBundle(tx, items)

		expect(repository.reserve).toHaveBeenNthCalledWith(1, tx, items[0])
		expect(repository.reserve).toHaveBeenNthCalledWith(2, tx, items[1])
	})

	it('keeps already-canonical input in place', async () => {
		const { service, repository } = await createService()
		const tx = transaction()
		const items: ReservationItem[] = [
			{ resourceId: 'res-a', regionId: 'region-1', qty: 1n },
			{ resourceId: 'res-a', regionId: 'region-2', qty: 1n },
			{ resourceId: 'res-b', regionId: 'region-1', qty: 1n },
		]

		await service.reserveBundle(tx, items)

		expect(repository.reserve.mock.calls.map(([, item]) => item)).toEqual(items)
	})

	it('commits reservations in canonical (resource, region) order', async () => {
		const { service, repository } = await createService()
		const tx = transaction()

		await service.commitReservation(tx, ITEMS)

		expect(callOrder(repository.commit.mock.calls)).toEqual(CANONICAL_ORDER)
	})

	it('releases reservations in canonical (resource, region) order', async () => {
		const { service, repository } = await createService()
		const tx = transaction()

		await service.releaseReservation(tx, ITEMS)

		expect(callOrder(repository.release.mock.calls)).toEqual(CANONICAL_ORDER)
	})

	it('treats an empty pool set as existing', async () => {
		const { service, repository } = await createService()

		await expect(service.poolsExist([])).resolves.toBe(true)
		expect(repository.countPools).not.toHaveBeenCalled()
	})

	it('reports pools exist when every key has a row', async () => {
		const { service, repository } = await createService()
		const keys: CapacityPoolKey[] = [
			{ resourceId: 'resource-cpu', regionId: 'region-1' },
			{ resourceId: 'resource-memory', regionId: 'region-1' },
		]
		repository.countPools.mockResolvedValue(2)

		await expect(service.poolsExist(keys)).resolves.toBe(true)
		expect(repository.countPools).toHaveBeenCalledWith(keys)
	})

	it('reports pools missing when a key has no row', async () => {
		const { service, repository } = await createService()
		repository.countPools.mockResolvedValue(1)

		await expect(service.poolsExist([
			{ resourceId: 'resource-cpu', regionId: 'region-1' },
			{ resourceId: 'resource-memory', regionId: 'region-1' },
		])).resolves.toBe(false)
	})

	it('joins capacity rows onto catalog resources and exposes available', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU, MEMORY, STORAGE])
		products.listProducts.mockResolvedValue([])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 10n, reserved: 2n, allocated: 1n },
			{ resourceId: 'resource-memory', total: 4096n, reserved: 100n, allocated: 24n },
		])

		await expect(service.availability('eu-west')).resolves.toEqual({
			resources: [
				{
					resourceId: 'resource-cpu',
					code: 'cpu',
					name: 'CPU',
					baseUnit: 'millicore',
					total: 10n,
					reserved: 2n,
					allocated: 1n,
					available: 7n,
				},
				{
					resourceId: 'resource-memory',
					code: 'memory',
					name: 'Memory',
					baseUnit: 'mib',
					total: 4096n,
					reserved: 100n,
					allocated: 24n,
					available: 3972n,
				},
			],
			products: [],
		})
		expect(regions.getRegionByCode).toHaveBeenCalledWith('eu-west')
		expect(resources.listResources).toHaveBeenCalledWith()
		expect(products.listProducts).toHaveBeenCalledWith('eu-west')
		expect(repository.findByRegion).toHaveBeenCalledWith('region-1')
	})

	it('floors maxOrderableUnits from available capacity', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU])
		products.listProducts.mockResolvedValue([
			makeProduct([{ resourceId: 'resource-cpu', quantityPerUnit: 2n }]),
		])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 10n, reserved: 3n, allocated: 0n },
		])

		const view = await service.availability('eu-west')

		expect(view.products).toEqual([
			{
				productId: 'product-1',
				sku: 'vm-small',
				name: 'VM Small',
				maxOrderableUnits: 3n,
			},
		])
	})

	it('takes the minimum across the bundle resources', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU, MEMORY])
		products.listProducts.mockResolvedValue([
			makeProduct([
				{ resourceId: 'resource-cpu', quantityPerUnit: 2n },
				{ resourceId: 'resource-memory', quantityPerUnit: 1n },
			]),
		])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 10n, reserved: 0n, allocated: 0n },
			{ resourceId: 'resource-memory', total: 3n, reserved: 0n, allocated: 0n },
		])

		const view = await service.availability('eu-west')

		expect(view.products[0]?.maxOrderableUnits).toBe(3n)
	})

	it('returns zero when a bundle resource is exhausted', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU, MEMORY])
		products.listProducts.mockResolvedValue([
			makeProduct([
				{ resourceId: 'resource-cpu', quantityPerUnit: 2n },
				{ resourceId: 'resource-memory', quantityPerUnit: 1n },
			]),
		])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 4n, reserved: 4n, allocated: 0n },
			{ resourceId: 'resource-memory', total: 10n, reserved: 0n, allocated: 0n },
		])

		const view = await service.availability('eu-west')

		expect(view.products[0]?.maxOrderableUnits).toBe(0n)
	})

	it('returns zero when a bundle resource has no pool in the region', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU, MEMORY])
		products.listProducts.mockResolvedValue([
			makeProduct([
				{ resourceId: 'resource-cpu', quantityPerUnit: 2n },
				{ resourceId: 'resource-memory', quantityPerUnit: 1n },
			]),
		])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 10n, reserved: 0n, allocated: 0n },
		])

		const view = await service.availability('eu-west')

		expect(view.products[0]?.maxOrderableUnits).toBe(0n)
	})

	it('returns zero for an empty bundle', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockResolvedValue(REGION)
		resources.listResources.mockResolvedValue([CPU])
		products.listProducts.mockResolvedValue([makeProduct([])])
		repository.findByRegion.mockResolvedValue([
			{ resourceId: 'resource-cpu', total: 10n, reserved: 0n, allocated: 0n },
		])

		const view = await service.availability('eu-west')

		expect(view.products[0]?.maxOrderableUnits).toBe(0n)
	})

	it('propagates an unknown region without product or pool reads', async () => {
		const { service, repository, regions, resources, products } = await createService()
		regions.getRegionByCode.mockRejectedValue({ code: 'UNKNOWN_REGION' })

		await expect(service.availability('nowhere'))
			.rejects.toMatchObject({ code: 'UNKNOWN_REGION' })
		expect(resources.listResources).not.toHaveBeenCalled()
		expect(products.listProducts).not.toHaveBeenCalled()
		expect(repository.findByRegion).not.toHaveBeenCalled()
	})
})
