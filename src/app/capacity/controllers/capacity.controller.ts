import { Throttle } from '@nestjs/throttler'
import { Controller, Get, Query, UseGuards } from '@nestjs/common'
import {
	ApiBadRequestResponse,
	ApiOkResponse,
	ApiOperation,
	ApiQuery,
	ApiTags,
	ApiTooManyRequestsResponse,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger'

import { serialize } from '@/lib/utils/serialize'
import { AuthGuard } from '@/lib/guards/auth.guard'
import { AppException } from '@/lib/utils/app.exception'
import { throttlingConfig } from '@/configs/throttling.config'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { CapacityResponseDto } from '@/app/capacity/dto/capacity-response.dto'

@ApiTags('Capacity')
@UseGuards(AuthGuard)
// Declares the `capacityView` bucket so `skipUnlessDeclared('capacityView')`
// (ops module) lets the global throttler guard apply it to this route only.
// `throttlingConfig()` reads `process.env` directly — the same source the
// ConfigService load factory uses — and is called at decoration time because
// decorators evaluate at import, before any ConfigService exists.
@Throttle({
	capacityView: { limit: throttlingConfig().capacityViewPerMin, ttl: 60_000 },
})
@Controller('capacity')
export class CapacityController {
	constructor(private readonly capacity: CapacityService) {}

	/**
	 * `GET /v1/capacity?region={code}` — the advisory availability view (no locks;
	 * the authoritative check is the submit transaction). Thin by design
	 * (modules.md): the guard establishes identity, the service owns the view,
	 * this class owns the query boundary and the wire shape.
	 */
	@ApiOperation({
		summary: 'View the advisory availability of a region',
		description:
			'Returns, per resource pool, `total`, `reserved`, `allocated` and '
			+ '`available`, and per product the derived `maxOrderableUnits` — '
			+ '`floor(min over bundle resources of available ÷ quantityPerUnit)`, '
			+ 'zero when any bundle resource is exhausted. ADVISORY by design: the '
			+ 'view takes no locks and may be stale by the time a request is '
			+ 'submitted — the authoritative check is the increment-then-verify '
			+ 'inside the submit transaction, so exhaustion seen here resurfaces '
			+ 'there as `INSUFFICIENT_CAPACITY`. Requires `Authorization: Bearer '
			+ '<api-key>`.',
	})
	@ApiQuery({
		name: 'region',
		required: true,
		type: String,
		description: 'Region code, as listed by `GET /v1/regions`.',
		example: 'tehran',
	})
	@ApiOkResponse({
		type: CapacityResponseDto,
		description: 'The region availability view, envelope-wrapped.',
		examples: {
			tehran: {
				summary: 'Tehran — one vm-s request holds 2 units reserved',
				value: {
					data: {
						resources: [
							{
								resourceId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
								code: 'cpu',
								name: 'CPU',
								baseUnit: 'millicore',
								total: 1_000_000,
								reserved: 4000,
								allocated: 0,
								available: 996_000,
							},
							{
								resourceId: 'd4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f80',
								code: 'ip',
								name: 'Public IP',
								baseUnit: 'count',
								total: 5,
								reserved: 2,
								allocated: 0,
								available: 3,
							},
						],
						products: [
							{
								productId: '4f5a6b7c-8d9e-4f0a-1b2c-3d4e5f6a7b8c',
								sku: 'vm-s',
								name: 'VM Small',
								// Bottlenecked by the scarce ip pool: 3 ÷ 1 per unit.
								maxOrderableUnits: 3,
							},
							{
								productId: '5a6b7c8d-9e0f-4a1b-2c3d-4e5f6a7b8c9d',
								sku: 'public-ip',
								name: 'Public IP',
								maxOrderableUnits: 3,
							},
						],
					},
					meta: {},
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
	@ApiTooManyRequestsResponse({
		description:
			'The `capacityView` throttle bucket (per API key) is exhausted — back '
			+ 'off and retry after `Retry-After`.',
		examples: {
			'rate-limited': {
				summary: 'Too many capacity views per minute',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'Too many requests; please slow down and retry.',
					error: 'RATE_LIMITED',
				},
			},
		},
	})
	@Get()
	async view(@Query('region') region: string | undefined): Promise<CapacityResponseDto> {
		if (region === undefined || region === '') {
			throw new AppException('INVALID_QUERY')
		}

		const view = await this.capacity.availability(region)

		return serialize(CapacityResponseDto, view)
	}
}
