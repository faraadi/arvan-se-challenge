import { Controller, Get, UseGuards } from '@nestjs/common'
import {
	ApiOkResponse,
	ApiOperation,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger'

import { serialize } from '@/lib/utils/serialize'
import { AuthGuard } from '@/lib/guards/auth.guard'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RegionResponseDto } from '@/app/catalog/regions/dto/region-response.dto'

@ApiTags('Regions')
@UseGuards(AuthGuard)
@Controller('regions')
export class RegionsController {
	constructor(private readonly regions: RegionsService) {}

	/**
	 * Advisory catalog read: no params, no pagination — capacity and
	 * availability live under `GET /v1/capacity` (docs/design/api.md).
	 */
	@ApiOperation({
		summary: 'List active regions',
		description:
			'Returns every active region in the catalog. A plain catalog read: '
			+ 'unpaginated and advisory — per-region availability lives under '
			+ '`GET /v1/capacity`. Requires `Authorization: Bearer <api-key>`.',
	})
	@ApiOkResponse({
		isArray: true,
		type: RegionResponseDto,
		description: 'The active regions, envelope-wrapped.',
		examples: {
			'active-regions': {
				summary: 'The seeded regions',
				value: {
					data: [
						{
							id: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
							code: 'tehran',
							name: 'Tehran',
						},
						{
							id: '8b9c0d1e-2f3a-4b4c-9d5e-6f7a8b9c0d1e',
							code: 'shiraz',
							name: 'Shiraz',
						},
					],
					meta: {},
					ok: true,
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
	async list(): Promise<RegionResponseDto[]> {
		const regions = await this.regions.listRegions()

		return serialize(RegionResponseDto, regions)
	}
}
