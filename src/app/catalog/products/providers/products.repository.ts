import { Inject, Injectable } from '@nestjs/common'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { ProductWithBundle } from '@/app/catalog/products/types/product.types'

/**
 * Bundle lines are ordered by resource id so callers always receive a stable,
 * canonical shape (the same order the reservation path will use).
 */
const BUNDLE_INCLUDE = {
	resources: {
		orderBy: { resourceId: 'asc' },
	},
} as const

@Injectable()
export class ProductsRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	findActiveByRegion(regionId: string): Promise<ProductWithBundle[]> {
		return this.prisma.product.findMany({
			where: {
				isActive: true,
				offerings: { some: { regionId } },
			},
			orderBy: { sku: 'asc' },
			include: BUNDLE_INCLUDE,
		})
	}

	findBySku(sku: string): Promise<ProductWithBundle | null> {
		return this.prisma.product.findUnique({
			where: { sku },
			include: BUNDLE_INCLUDE,
		})
	}
}
