import { Module } from '@nestjs/common'

import { CatalogModule } from '@/app/catalog/catalog.module'
import { CapacityModule } from '@/app/capacity/capacity.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'

/**
 * The Request aggregate: submit, the lifecycle transitions, and the event log.
 * Other modules consume only `RequestsService`; HTTP mapping arrives with the
 * controller plan.
 */
@Module({
	imports: [CatalogModule, CapacityModule, ContractsModule],
	providers: [RequestsService, RequestsRepository],
	exports: [RequestsService],
})
export class RequestsModule {}
