import { Inject, Injectable } from '@nestjs/common'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { OfferingKey } from '@/app/catalog/offerings/types/offering.types'

@Injectable()
export class OfferingsRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	async exists({ productId, regionId }: OfferingKey): Promise<boolean> {
		const count = await this.prisma.productOffering.count({
			where: { productId, regionId },
		})

		return count > 0
	}
}
