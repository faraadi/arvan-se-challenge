import { Module } from '@nestjs/common'

import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RegionsRepository } from '@/app/catalog/regions/providers/regions.repository'

@Module({
	providers: [RegionsService, RegionsRepository],
	exports: [RegionsService],
})
export class RegionsModule {}
