import { requireId } from './helpers'
import { BUNDLE_LINES } from './data/bundles'

import type { Prisma } from '@prisma/client'
import type { ProductSku } from './data/products'
import type { ResourceCode } from './data/resources'

export async function seedBundles(
	tx: Prisma.TransactionClient,
	productIds: ReadonlyMap<ProductSku, string>,
	resourceIds: ReadonlyMap<ResourceCode, string>,
): Promise<void> {
	for (const line of BUNDLE_LINES) {
		const productId = requireId(productIds, line.sku, 'product')
		const resourceId = requireId(resourceIds, line.resource, 'resource')
		await tx.productResource.upsert({
			where: { productId_resourceId: { productId, resourceId } },
			create: { productId, resourceId, quantityPerUnit: line.quantityPerUnit },
			update: { quantityPerUnit: line.quantityPerUnit },
		})
	}
}
