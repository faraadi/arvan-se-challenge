import { Module } from '@nestjs/common'

import { CatalogModule } from '@/app/catalog/catalog.module'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { CapacityRepository } from '@/app/capacity/providers/capacity.repository'
import { CapacityController } from '@/app/capacity/controllers/capacity.controller'

/**
 * Owns the `capacity` table. Consumers (submit, confirm, cancel, expiry) use
 * `CapacityService` on their own transaction; catalog lookups go through the
 * catalog module's public services only.
 */
@Module({
	controllers: [CapacityController],
	imports: [CatalogModule],
	providers: [CapacityService, CapacityRepository],
	exports: [CapacityService],
})
export class CapacityModule {}
