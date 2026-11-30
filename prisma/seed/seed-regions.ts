import { REGIONS } from './data/regions'

import type { Prisma } from '@prisma/client'
import type { RegionCode } from './data/regions'

export async function seedRegions(
	tx: Prisma.TransactionClient,
): Promise<Map<RegionCode, string>> {
	const ids = new Map<RegionCode, string>()
	for (const region of REGIONS) {
		const row = await tx.region.upsert({
			where: { code: region.code },
			create: { code: region.code, name: region.name, isActive: true },
			update: { name: region.name, isActive: true },
		})
		ids.set(region.code, row.id)
	}
	return ids
}
