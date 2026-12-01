import { PrismaClient } from '@prisma/client'

/**
 * Resets the mutable state the e2e journeys create — request rows and the
 * derived capacity/quota counters — back to the freshly seeded shape.
 *
 * The shared test database accumulates rows across runs, and the seeded
 * contractual caps are finite by design: confirmed lifecycle rows count
 * against a customer's active-request cap and quota ceiling forever, so
 * without this reset a second run inherits the first run's spend and trips
 * `ACTIVE_REQUEST_CAP_REACHED` / `QUOTA_CEILING_EXCEEDED` rejections. Wiping
 * the source records makes every run start deterministic; the counters are
 * derived state whose sources are gone, so zeroing IS the reconciled value.
 *
 * Child rows go before parents (`Restrict` foreign keys); the schema, the
 * catalog, and the seeded customers/quotas stay untouched. Call after
 * `ensureDatabase()` and before booting the app.
 */
export async function resetRequestsState(): Promise<void> {
	const prisma = new PrismaClient()

	try {
		await prisma.requestEvent.deleteMany()
		await prisma.requestResource.deleteMany()
		await prisma.request.deleteMany()
		await prisma.capacity.updateMany({ data: { reserved: 0, allocated: 0 } })
		await prisma.quota.updateMany({ data: { reserved: 0, allocated: 0 } })
	}
	finally {
		await prisma.$disconnect()
	}
}
