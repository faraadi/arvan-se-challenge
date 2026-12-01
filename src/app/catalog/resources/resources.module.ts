import { Module } from '@nestjs/common'

import { ResourcesService } from '@/app/catalog/resources/providers/resources.service'
import { ResourcesRepository } from '@/app/catalog/resources/providers/resources.repository'

@Module({
	providers: [ResourcesService, ResourcesRepository],
	exports: [ResourcesService],
})
export class ResourcesModule {}
