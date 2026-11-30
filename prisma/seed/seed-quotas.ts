import { requireId } from './helpers'
import { QUOTAS } from './data/quotas'

import type { Prisma } from '@prisma/client'
import type { ProductSku } from './data/products'
import type { CustomerName } from './data/customers'

export async function seedQuotas(
	tx: Prisma.TransactionClient,
	customerIds: ReadonlyMap<CustomerName, string>,
	productIds: ReadonlyMap<ProductSku, string>,
): Promise<void> {
	for (const quota of QUOTAS) {
		const customerId = requireId(customerIds, quota.customer, 'customer')
		const productId = requireId(productIds, quota.sku, 'product')
		await tx.quota.upsert({
			where: { customerId_productId: { customerId, productId } },
			create: {
				customerId,
				productId,
				ceiling: quota.ceiling,
				maxPerCustomer: quota.maxPerCustomer,
			},
			// reserved/allocated are live counters: never rewritten by seeding.
			update: {},
		})
	}
}
