import { Module } from '@nestjs/common'

import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RegionsRepository } from '@/app/catalog/regions/providers/regions.repository'
import { RegionsController } from '@/app/catalog/regions/controllers/regions.controller'

@Module({
	controllers: [RegionsController],
	providers: [RegionsService, RegionsRepository],
	exports: [RegionsService],
})
export class RegionsModule {}
