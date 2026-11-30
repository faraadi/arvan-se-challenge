import { PRODUCTS } from './data/products'

import type { Prisma } from '@prisma/client'
import type { ProductSku } from './data/products'

export async function seedProducts(
	tx: Prisma.TransactionClient,
): Promise<Map<ProductSku, string>> {
	const ids = new Map<ProductSku, string>()
	for (const product of PRODUCTS) {
		const row = await tx.product.upsert({
			where: { sku: product.sku },
			create: {
				sku: product.sku,
				name: product.name,
				isActive: true,
				increment: 1n,
				maxPerRequest: product.maxPerRequest,
			},
			update: {
				name: product.name,
				isActive: true,
				increment: 1n,
				maxPerRequest: product.maxPerRequest,
			},
		})
		ids.set(product.sku, row.id)
	}
	return ids
}
