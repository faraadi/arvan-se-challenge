import { RESOURCES } from './data/resources'

import type { Prisma } from '@prisma/client'
import type { ResourceCode } from './data/resources'

export async function seedResources(
	tx: Prisma.TransactionClient,
): Promise<Map<ResourceCode, string>> {
	const ids = new Map<ResourceCode, string>()
	for (const resource of RESOURCES) {
		const row = await tx.resource.upsert({
			where: { code: resource.code },
			create: {
				code: resource.code,
				name: resource.name,
				baseUnit: resource.baseUnit,
			},
			update: { name: resource.name, baseUnit: resource.baseUnit },
		})
		ids.set(resource.code, row.id)
	}
	return ids
}
