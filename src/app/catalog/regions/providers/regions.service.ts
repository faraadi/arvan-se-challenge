import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { RegionsRepository } from '@/app/catalog/regions/providers/regions.repository'

import type { RegionView } from '@/app/catalog/regions/types/region.types'

@Injectable()
export class RegionsService {
	constructor(
		@Inject(RegionsRepository) private readonly regions: RegionsRepository,
	) {}

	listRegions(): Promise<RegionView[]> {
		return this.regions.findActive()
	}

	/** Resolves the region code used by products, capacity, and submit. */
	async getRegionByCode(code: string): Promise<RegionView> {
		const region = await this.regions.findByCode(code)

		if (region === null) {
			throw new AppException('UNKNOWN_REGION')
		}

		return region
	}
}
