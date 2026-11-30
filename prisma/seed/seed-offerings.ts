import { requireId } from './helpers'
import { REGIONS } from './data/regions'
import { PRODUCTS } from './data/products'

import type { Prisma } from '@prisma/client'
import type { RegionCode } from './data/regions'
import type { ProductSku } from './data/products'

export async function seedOfferings(
	tx: Prisma.TransactionClient,
	productIds: ReadonlyMap<ProductSku, string>,
	regionIds: ReadonlyMap<RegionCode, string>,
): Promise<void> {
	for (const product of PRODUCTS) {
		const productId = requireId(productIds, product.sku, 'product')
		for (const region of REGIONS) {
			const regionId = requireId(regionIds, region.code, 'region')
			await tx.productOffering.upsert({
				where: { productId_regionId: { productId, regionId } },
				create: { productId, regionId },
				update: {},
			})
		}
	}
}
