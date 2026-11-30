import { sha256Hex } from './helpers'
import { CUSTOMERS } from './data/customers'

import type { Prisma } from '@prisma/client'
import type { CustomerName } from './data/customers'

export async function seedCustomers(
	tx: Prisma.TransactionClient,
): Promise<Map<CustomerName, string>> {
	const ids = new Map<CustomerName, string>()
	for (const customer of CUSTOMERS) {
		// Only the digest is stored; the raw development token never reaches the DB.
		const apiKeyHash = sha256Hex(customer.token)
		const row = await tx.customer.upsert({
			where: { apiKeyHash },
			create: { name: customer.name, apiKeyHash },
			update: { name: customer.name },
		})
		ids.set(customer.name, row.id)
	}
	return ids
}
