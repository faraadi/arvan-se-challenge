import { Controller, Get, Query, UseGuards } from '@nestjs/common'
import {
	ApiBadRequestResponse,
	ApiOkResponse,
	ApiOperation,
	ApiQuery,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger'

import { withMeta } from '@/lib/utils/envelope'
import { serialize } from '@/lib/utils/serialize'
import { AuthGuard } from '@/lib/guards/auth.guard'
import { AppException } from '@/lib/utils/app.exception'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ProductResponseDto } from '@/app/catalog/products/dto/product-response.dto'
import { PaginateProductDto } from '@/app/catalog/products/dto/paginate-product.dto'

import type { MetaResult } from '@/lib/utils/envelope'

/** `limit` default and ceiling per docs/design/api.md — catalog offset mode. */
const DEFAULT_LIMIT = 50

@ApiTags('Products')
@UseGuards(AuthGuard)
@Controller('products')
export class ProductsController {
	constructor(private readonly products: ProductsService) {}

	/**
	 * `GET /v1/products?region={code}` — the region's catalog with sales policy
	 * and per-unit bundle, offset-paginated. Thin by design (modules.md): the
	 * guard establishes identity, the service owns region resolution and product
	 * data, and this class owns only the query boundary and the wire shape.
	 */
	@ApiOperation({
		summary: 'List the product catalog of a region',
		description:
			'Returns the products offered in `region`, each with its sales policy '
			+ '(`increment`, `maxPerRequest`) and per-unit resource bundle. '
			+ 'Offset-paginated: `meta` carries `{ limit, offset, total }` over the '
			+ 'full region list (ADR 0015 — the catalog uses offset mode). An unknown '
			+ 'region fails with 400 `UNKNOWN_REGION`, a missing `region` with 400 '
			+ '`INVALID_QUERY`. Requires `Authorization: Bearer <api-key>`.',
	})
	@ApiQuery({
		name: 'region',
		required: true,
		type: String,
		description: 'Region code, as listed by `GET /v1/regions`.',
		example: 'tehran',
	})
	@ApiQuery({
		name: 'limit',
		required: false,
		type: Number,
		description: 'Page size (1–200). Default 50.',
		example: 50,
	})
	@ApiQuery({
		name: 'offset',
		required: false,
		type: Number,
		description: 'Rows to skip (≥ 0). Default 0.',
		example: 0,
	})
	@ApiOkResponse({
		isArray: true,
		type: ProductResponseDto,
		description: 'One page of the region catalog, envelope-wrapped.',
		examples: {
			'vm-small': {
				summary: 'One page holding VM Small',
				value: {
					data: [
						{
							id: '4f5a6b7c-8d9e-4f0a-1b2c-3d4e5f6a7b8c',
							sku: 'vm-s',
							name: 'VM Small',
							isActive: true,
							increment: 1,
							maxPerRequest: 10,
							resources: [
								{
									resourceId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
									quantityPerUnit: 2000,
								},
								{
									resourceId: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
									quantityPerUnit: 4096,
								},
								{
									resourceId: 'c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f',
									quantityPerUnit: 50,
								},
								{
									resourceId: 'd4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f80',
									quantityPerUnit: 1,
								},
							],
						},
					],
					meta: { limit: 50, offset: 0, total: 5 },
					ok: true,
				},
			},
		},
	})
	@ApiBadRequestResponse({
		description: 'Boundary validation — rejected before any domain logic runs.',
		examples: {
			'missing-region': {
				summary: 'The `region` query parameter is absent',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The query parameters are invalid.',
					error: 'INVALID_QUERY',
				},
			},
			'unknown-region': {
				summary: 'The region code is not in the catalog',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested region does not exist.',
					error: 'UNKNOWN_REGION',
				},
			},
		},
	})
	@ApiUnauthorizedResponse({
		description: 'The `Authorization` header is missing or the API key is unknown.',
		examples: {
			unauthorized: {
				summary: 'Missing or unknown API key',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request is not authorized.',
					error: 'UNAUTHORIZED',
				},
			},
		},
	})
	@Get()
	async list(
		@Query('region') region: string | undefined,
		@Query() pagination: PaginateProductDto,
	): Promise<MetaResult<ProductResponseDto[]>> {
		if (region === undefined || region === '') {
			throw new AppException('INVALID_QUERY')
		}

		const limit = pagination.limit ?? DEFAULT_LIMIT
		const offset = pagination.offset ?? 0

		// The catalog is small in v1 and the service has no pagination support:
		// the full region list is loaded and sliced in memory, and `total`
		// reports the FULL list length, not the page size (docs/design/api.md).
		const products = await this.products.listProducts(region)
		const total = products.length
		const page = products.slice(offset, offset + limit)

		return withMeta(serialize(ProductResponseDto, page), { limit, offset, total })
	}
}
