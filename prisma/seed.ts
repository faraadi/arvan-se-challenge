import { PrismaClient } from '@prisma/client'

import { seedQuotas } from './seed/seed-quotas'
import { seedRegions } from './seed/seed-regions'
import { seedBundles } from './seed/seed-bundles'
import { seedProducts } from './seed/seed-products'
import { seedCapacity } from './seed/seed-capacity'
import { reportCounts } from './seed/report-counts'
import { seedResources } from './seed/seed-resources'
import { seedOfferings } from './seed/seed-offerings'
import { seedCustomers } from './seed/seed-customers'
import { seedWorkerLock } from './seed/seed-worker-lock'

/**
 * Idempotent development seed. Every write is an upsert against a unique key,
 * so running it twice leaves the database contents unchanged.
 *
 * Reference data (regions, resources, products, bundles, offerings) and
 * customer names are re-applied on update so the seed repairs drift. Rows that
 * carry maintained state (capacity and quota counters, the sweep lease) use an
 * empty update: they are created once and never reset by seeding.
 */

const prisma = new PrismaClient()

async function main(): Promise<void> {
	try {
		await prisma.$transaction(async (tx) => {
			const regionIds = await seedRegions(tx)
			const resourceIds = await seedResources(tx)
			const productIds = await seedProducts(tx)
			await seedBundles(tx, productIds, resourceIds)
			await seedOfferings(tx, productIds, regionIds)
			await seedCapacity(tx, regionIds, resourceIds)
			const customerIds = await seedCustomers(tx)
			await seedQuotas(tx, customerIds, productIds)
			await seedWorkerLock(tx)
		})

		await reportCounts(prisma)
	}
	finally {
		await prisma.$disconnect()
	}
}

main().catch((error: unknown) => {
	const detail = error instanceof Error
		? (error.stack ?? error.message)
		: String(error)
	process.stderr.write(`Seed failed: ${detail}\n`)
	process.exitCode = 1
})
