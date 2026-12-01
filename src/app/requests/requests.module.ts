import { Module } from '@nestjs/common'

import { CatalogModule } from '@/app/catalog/catalog.module'
import { CapacityModule } from '@/app/capacity/capacity.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'
import { RequestsController } from '@/app/requests/controllers/requests.controller'

/**
 * The Request aggregate: submit, the lifecycle transitions, and the event
 * log. Other modules consume only `RequestsService`; the HTTP surface is the
 * controller's boundary concern (ADR 0021) and stays inside this module.
 */
@Module({
	imports: [CatalogModule, CapacityModule, ContractsModule],
	controllers: [RequestsController],
	providers: [RequestsService, RequestsRepository],
	exports: [RequestsService],
})
export class RequestsModule {}
