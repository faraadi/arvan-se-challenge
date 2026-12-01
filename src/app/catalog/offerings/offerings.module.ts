import { Module } from '@nestjs/common'

import { OfferingsService } from '@/app/catalog/offerings/providers/offerings.service'
import { OfferingsRepository } from '@/app/catalog/offerings/providers/offerings.repository'

@Module({
	providers: [OfferingsService, OfferingsRepository],
	exports: [OfferingsService],
})
export class OfferingsModule {}
