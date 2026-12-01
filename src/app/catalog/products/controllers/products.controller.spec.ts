import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { serialize } from '@/lib/utils/serialize'
import { AppException } from '@/lib/utils/app.exception'
import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { EnvelopeValidationPipe } from '@/lib/pipes/envelope-validation.pipe'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { PaginateProductDto } from '@/app/catalog/products/dto/paginate-product.dto'
import { ProductsController } from '@/app/catalog/products/controllers/products.controller'
import {
	ProductBundleLineResponseDto,
	ProductResponseDto,
} from '@/app/catalog/products/dto/product-response.dto'

import type { Mock } from 'vitest'
import type { ArgumentMetadata } from '@nestjs/common'
import type { ProductView } from '@/app/catalog/products/types/product.types'

interface ProductsServiceMock {
	listProducts: Mock<(regionCode: string) => Promise<ProductView[]>>
}

function product(sku: string): ProductView {
	return {
		id: `product-${sku}`,
		sku,
		name: `Product ${sku}`,
		isActive: true,
		increment: 1n,
		maxPerRequest: 10n,
		resources: [{ resourceId: 'resource-cpu', quantityPerUnit: 2000n }],
	}
}

/** A real DTO instance, exactly what the per-param ValidationPipe would hand over. */
function paginate(limit?: number, offset?: number): PaginateProductDto {
	const query = new PaginateProductDto()

	if (limit !== undefined) {
		query.limit = limit
	}

	if (offset !== undefined) {
		query.offset = offset
	}

	return query
}

async function createController(): Promise<{
	controller: ProductsController
	products: ProductsServiceMock
}> {
	const products: ProductsServiceMock = { listProducts: vi.fn() }

	const moduleRef = await Test.createTestingModule({
		controllers: [ProductsController],
		providers: [
			{ provide: ProductsService, useValue: products },
			// The controller declares @UseGuards(AuthGuard); Nest instantiates the
			// guard class at module init, so its dependencies must resolve here.
			{ provide: CUSTOMER_RESOLVER, useValue: { resolveByApiKeyHash: vi.fn() } },
			{ provide: MetricsService, useValue: { recordGuardRejection: vi.fn() } },
		],
	}).compile()

	return { controller: moduleRef.get(ProductsController), products }
}

describe('ProductsController', () => {
	it('maps service views through the response DTO, bigint quantities to numbers', async () => {
		const { controller, products } = await createController()
		products.listProducts.mockResolvedValue([product('vm-s')])

		const result = await controller.list('tehran', paginate(50, 0))

		expect(result.data).toEqual([{
			id: 'product-vm-s',
			sku: 'vm-s',
			name: 'Product vm-s',
			isActive: true,
			increment: 1,
			maxPerRequest: 10,
			resources: [{ resourceId: 'resource-cpu', quantityPerUnit: 2000 }],
		}])
		// `@Type` recursion: the nested lines are real DTO instances and the
		// quantities arrived as JSON numbers, not strings.
		expect(result.data[0]).toBeInstanceOf(ProductResponseDto)
		expect(result.data[0]?.resources[0]).toBeInstanceOf(ProductBundleLineResponseDto)
		expect(typeof result.data[0]?.resources[0]?.quantityPerUnit).toBe('number')
		expect(result.meta).toEqual({ limit: 50, offset: 0, total: 1 })
		expect(products.listProducts).toHaveBeenCalledWith('tehran')
	})

	it('slices in memory and reports total over the FULL list', async () => {
		const { controller, products } = await createController()
		products.listProducts.mockResolvedValue([
			product('a'),
			product('b'),
			product('c'),
			product('d'),
			product('e'),
		])

		const result = await controller.list('tehran', paginate(2, 1))

		expect(result.data).toHaveLength(2)
		expect(result.data[0]?.sku).toBe('b')
		expect(result.meta).toEqual({ limit: 2, offset: 1, total: 5 })
	})

	it('defaults limit to 50 and offset to 0', async () => {
		const { controller, products } = await createController()
		products.listProducts.mockResolvedValue([])

		const result = await controller.list('tehran', paginate())

		expect(result.data).toEqual([])
		expect(result.meta).toEqual({ limit: 50, offset: 0, total: 0 })
	})

	it('rejects a missing or empty region with INVALID_QUERY', async () => {
		const { controller } = await createController()

		await expect(controller.list(undefined, paginate())).rejects.toMatchObject({
			code: 'INVALID_QUERY',
		})
		await expect(controller.list('', paginate())).rejects.toMatchObject({
			code: 'INVALID_QUERY',
		})
	})

	it('propagates a service-thrown AppException unchanged', async () => {
		const { controller, products } = await createController()
		products.listProducts.mockRejectedValue(new AppException('UNKNOWN_REGION'))

		await expect(controller.list('nowhere', paginate())).rejects.toMatchObject({
			code: 'UNKNOWN_REGION',
		})
	})

	it('keeps only @Expose fields when the response DTO is serialized directly', () => {
		const [line] = serialize(ProductBundleLineResponseDto, [{
			resourceId: 'resource-cpu',
			quantityPerUnit: 2000n,
			regionId: 'must-not-leak',
		}])

		expect(line).toEqual({ resourceId: 'resource-cpu', quantityPerUnit: 2000 })
		expect(line).not.toHaveProperty('regionId')
		expect(typeof line?.quantityPerUnit).toBe('number')
	})

	/** The single validation boundary — exactly what the global pipe runs. */
	const queryPipe = new EnvelopeValidationPipe()

	const QUERY_META: ArgumentMetadata = {
		metatype: PaginateProductDto,
		type: 'query',
		data: undefined,
	}

	it('transforms query strings into a whitelisted PaginateProductDto instance', async () => {
		const query: unknown = await queryPipe.transform(
			{ limit: '3', offset: '4', extra: 'x' },
			QUERY_META,
		)

		expect(query).toEqual({ limit: 3, offset: 4 })
		expect(query).toBeInstanceOf(PaginateProductDto)
		expect(query).not.toHaveProperty('extra')
	})

	it('leaves absent fields undefined so optional validation skips them', async () => {
		const query: unknown = await queryPipe.transform(
			{ limit: '3' },
			QUERY_META,
		)

		expect(query).toEqual({ limit: 3 })
		// The class-transformer instance still declares the unset field; the
		// contract is that it stays undefined, not a coerced NaN.
		expect((query as PaginateProductDto).offset).toBeUndefined()
	})

	it('coerces the present field while the absent one stays undefined', async () => {
		const query: unknown = await queryPipe.transform(
			{ offset: '4' },
			QUERY_META,
		)

		expect(query).toEqual({ offset: 4 })
		expect((query as PaginateProductDto).limit).toBeUndefined()
	})

	it('stays stable when a second pipe pass sees the first pipe\'s instance', async () => {
		// Interceptor/guard chains can re-run pipes over the same param; the
		// second pass receives the first pass's instance, where the unset
		// fields exist as own properties holding `undefined`. The guards in
		// the transforms must keep them undefined (never NaN).
		const once: unknown = await new EnvelopeValidationPipe().transform(
			{ limit: '3' },
			QUERY_META,
		)
		const twice: unknown = await queryPipe.transform(once, QUERY_META)

		expect(twice).toEqual({ limit: 3 })
		expect((twice as PaginateProductDto).offset).toBeUndefined()

		const offsetOnly: unknown = await new EnvelopeValidationPipe().transform(
			{ offset: '4' },
			QUERY_META,
		)
		const twiceOffset: unknown = await queryPipe.transform(offsetOnly, QUERY_META)

		expect(twiceOffset).toEqual({ offset: 4 })
		expect((twiceOffset as PaginateProductDto).limit).toBeUndefined()
	})

	it('maps structural query violations to INVALID_QUERY through the boundary', async () => {
		await expect(queryPipe.transform(
			{ limit: 'nope' },
			QUERY_META,
		)).rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform(
			{ limit: '0' },
			QUERY_META,
		)).rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform(
			{ limit: '1.5' },
			QUERY_META,
		)).rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform(
			{ offset: '-1' },
			QUERY_META,
		)).rejects.toMatchObject({ code: 'INVALID_QUERY' })
	})
})
