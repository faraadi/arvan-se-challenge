import { Module } from '@nestjs/common'

import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { ContractsService } from '@/app/contracts/providers/contracts.service'
import { ContractsRepository } from '@/app/contracts/providers/contracts.repository'

/**
 * Owns the `customers` and `quotas` tables and implements the lib guard's
 * `CUSTOMER_RESOLVER` seam. Other modules consume only `ContractsService`:
 * the contract reservation primitives and authentication lookups.
 */
@Module({
	providers: [
		ContractsService,
		ContractsRepository,
		{ provide: CUSTOMER_RESOLVER, useExisting: ContractsService },
	],
	exports: [ContractsService, CUSTOMER_RESOLVER],
})
export class ContractsModule {}
