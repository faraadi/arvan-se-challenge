import { requireId } from './helpers'
import { REGIONS } from './data/regions'
import { CAPACITY_TOTALS } from './data/capacity'

import type { Prisma } from '@prisma/client'
import type { RegionCode } from './data/regions'
import type { ResourceCode } from './data/resources'

export async function seedCapacity(
	tx: Prisma.TransactionClient,
	regionIds: ReadonlyMap<RegionCode, string>,
	resourceIds: ReadonlyMap<ResourceCode, string>,
): Promise<void> {
	for (const pool of CAPACITY_TOTALS) {
		const resourceId = requireId(resourceIds, pool.resource, 'resource')
		for (const region of REGIONS) {
			const regionId = requireId(regionIds, region.code, 'region')
			await tx.capacity.upsert({
				where: { resourceId_regionId: { resourceId, regionId } },
				create: { resourceId, regionId, total: pool[region.code] },
				// reserved/allocated are live counters: never rewritten by seeding.
				update: {},
			})
		}
	}
}
