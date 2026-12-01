import { Inject, Injectable } from '@nestjs/common'

import { OfferingsRepository } from '@/app/catalog/offerings/providers/offerings.repository'

@Injectable()
export class OfferingsService {
	constructor(
		@Inject(OfferingsRepository) private readonly offerings: OfferingsRepository,
	) {}

	/** Whether the product is sold in the region (submit gate 1). */
	offeringExists(productId: string, regionId: string): Promise<boolean> {
		return this.offerings.exists({ productId, regionId })
	}
}
