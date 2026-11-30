import type { PrismaClient } from '@prisma/client'

export async function reportCounts(prismaClient: PrismaClient): Promise<void> {
	const [
		regions,
		resources,
		products,
		productResources,
		productOfferings,
		capacity,
		customers,
		quotas,
		workerLocks,
	] = await Promise.all([
		prismaClient.region.count(),
		prismaClient.resource.count(),
		prismaClient.product.count(),
		prismaClient.productResource.count(),
		prismaClient.productOffering.count(),
		prismaClient.capacity.count(),
		prismaClient.customer.count(),
		prismaClient.quota.count(),
		prismaClient.workerLock.count(),
	])
	const summary = [
		'Seed complete:',
		`regions=${regions}`,
		`resources=${resources}`,
		`products=${products}`,
		`productResources=${productResources}`,
		`productOfferings=${productOfferings}`,
		`capacity=${capacity}`,
		`customers=${customers}`,
		`quotas=${quotas}`,
		`workerLocks=${workerLocks}`,
	].join(' ')
	process.stdout.write(`${summary}\n`)
}
