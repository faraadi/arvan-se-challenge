import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'

import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { PrismaClient } from '@prisma/client'

import { CatalogModule } from '@/app/catalog/catalog.module'
import { reservationsConfig, loggingConfig } from '@/configs'
import { CapacityModule } from '@/app/capacity/capacity.module'
import { RequestsModule } from '@/app/requests/requests.module'
import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { RequestsService } from '@/app/requests/providers/requests.service'

import { TEST_DATABASE_URL } from './env'

import type { TestingModule } from '@nestjs/testing'
import type { Prisma, Capacity, Customer, Product, Quota, Region, Resource } from '@prisma/client'

/**
 * Stable advisory-lock key. Parallel vitest workers serialize the schema
 * bootstrap on it, so `migrate deploy` + seed run exactly once even when
 * several workers import this module at the same moment.
 */
const BOOTSTRAP_LOCK_KEY = 913_202_001

/**
 * Idempotent test-database bootstrap. The advisory xact lock is released with
 * the transaction; workers that lose the race block, then see the schema and
 * skip the child processes.
 */
export async function ensureDatabase(): Promise<void> {
	const prisma = new PrismaClient()

	try {
		await prisma.$transaction(
			async (tx) => {
				await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_KEY}::bigint)`

				const rows = await tx.$queryRaw<{ present: boolean }[]>`
					SELECT to_regclass('public.requests') IS NOT NULL AS present
				`

				if (rows[0]?.present === true) {
					return
				}

				const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL }
				// The repository's own package scripts are trusted input; this is a test bootstrap.
				// eslint-disable-next-line sonarjs/no-os-command-from-path
				execFileSync('pnpm', ['migrate'], { env, stdio: 'inherit' })
				// eslint-disable-next-line sonarjs/no-os-command-from-path
				execFileSync('pnpm', ['seed'], { env, stdio: 'inherit' })
			},
			{ maxWait: 60_000, timeout: 180_000 },
		)
	}
	finally {
		await prisma.$disconnect()
	}
}

export interface RequestsTestContext {
	moduleRef: TestingModule
	prisma: PrismaService
	service: RequestsService
	close: () => Promise<void>
}

/** Boots the real requests graph against the test database. */
export async function createRequestsModule(): Promise<RequestsTestContext> {
	const moduleRef = await Test.createTestingModule({
		imports: [
			ConfigModule.forRoot({ isGlobal: true, load: [reservationsConfig, loggingConfig] }),
			LoggerModule,
			PrismaModule,
			// The /v1 controllers declare @UseGuards(AuthGuard), whose guard class
			// is instantiated at module init and injects MetricsService.
			MetricsModule,
			CatalogModule,
			CapacityModule,
			ContractsModule,
			RequestsModule,
		],
	}).compile()

	await moduleRef.init()

	return {
		moduleRef,
		prisma: moduleRef.get(PrismaService),
		service: moduleRef.get(RequestsService),
		close: () => moduleRef.close(),
	}
}

let sequence = 0

/** Unique reference codes so parallel suites and repeated runs never collide. */
function uniqueCode(prefix: string): string {
	sequence += 1

	return `${prefix}-${String(sequence)}-${randomUUID().slice(0, 8)}`
}

interface ProductOptions {
	increment?: bigint
	maxPerRequest?: bigint
	active?: boolean
}

interface QuotaOptions {
	ceiling: bigint
	maxPerCustomer?: number | null
}

/**
 * Explicit fixture factory over the test `PrismaService`. Every row it creates
 * is tracked so `cleanup()` removes exactly the fixture data — seed rows are
 * never truncated.
 */
export class TestWorld {
	private readonly regionIds: string[] = []
	private readonly resourceIds: string[] = []
	private readonly productIds: string[] = []
	private readonly offeringIds: string[] = []
	private readonly capacityIds: string[] = []
	private readonly customerIds: string[] = []
	private readonly quotaIds: string[] = []

	constructor(private readonly prisma: PrismaService) {}

	async region(): Promise<Region> {
		const region = await this.prisma.region.create({
			data: { code: uniqueCode('region'), name: 'Test Region' },
		})
		this.regionIds.push(region.id)

		return region
	}

	async resource(baseUnit = 'unit'): Promise<Resource> {
		const resource = await this.prisma.resource.create({
			data: { code: uniqueCode('resource'), name: 'Test Resource', baseUnit },
		})
		this.resourceIds.push(resource.id)

		return resource
	}

	async product(options: ProductOptions = {}): Promise<Product> {
		const product = await this.prisma.product.create({
			data: {
				sku: uniqueCode('sku'),
				name: 'Test Product',
				isActive: options.active ?? true,
				increment: options.increment ?? 1n,
				maxPerRequest: options.maxPerRequest ?? 1000n,
			},
		})
		this.productIds.push(product.id)

		return product
	}

	async bundle(
		productId: string,
		lines: { resourceId: string, quantityPerUnit: bigint }[],
	): Promise<void> {
		await this.prisma.productResource.createMany({
			data: lines.map(line => ({
				productId,
				resourceId: line.resourceId,
				quantityPerUnit: line.quantityPerUnit,
			})),
		})
	}

	async offering(productId: string, regionId: string): Promise<void> {
		const offering = await this.prisma.productOffering.create({
			data: { productId, regionId },
		})
		this.offeringIds.push(offering.id)
	}

	async capacity(resourceId: string, regionId: string, total: bigint): Promise<Capacity> {
		const pool = await this.prisma.capacity.create({
			data: { resourceId, regionId, total },
		})
		this.capacityIds.push(pool.id)

		return pool
	}

	async customer(name = 'Test Customer'): Promise<Customer> {
		const customer = await this.prisma.customer.create({
			data: { name, apiKeyHash: uniqueCode('api-key-hash') },
		})
		this.customerIds.push(customer.id)

		return customer
	}

	async quota(customerId: string, productId: string, options: QuotaOptions): Promise<Quota> {
		const quota = await this.prisma.quota.create({
			data: {
				customerId,
				productId,
				ceiling: options.ceiling,
				maxPerCustomer: options.maxPerCustomer ?? null,
			},
		})
		this.quotaIds.push(quota.id)

		return quota
	}

	/** Removes only this world's rows, in FK-safe order. Safe to call twice. */
	async cleanup(): Promise<void> {
		try {
			await this.prisma.$transaction(async (tx) => {
				await this.deleteRequests(tx)

				await tx.quota.deleteMany({ where: { id: { in: this.quotaIds } } })
				await tx.capacity.deleteMany({ where: { id: { in: this.capacityIds } } })
				await tx.productOffering.deleteMany({ where: { id: { in: this.offeringIds } } })
				await tx.productResource.deleteMany({ where: { productId: { in: this.productIds } } })
				await tx.product.deleteMany({ where: { id: { in: this.productIds } } })
				await tx.customer.deleteMany({ where: { id: { in: this.customerIds } } })
				await tx.resource.deleteMany({ where: { id: { in: this.resourceIds } } })
				await tx.region.deleteMany({ where: { id: { in: this.regionIds } } })
			})
		}
		finally {
			this.regionIds.length = 0
			this.resourceIds.length = 0
			this.productIds.length = 0
			this.offeringIds.length = 0
			this.capacityIds.length = 0
			this.customerIds.length = 0
			this.quotaIds.length = 0
		}
	}

	private async deleteRequests(tx: Prisma.TransactionClient): Promise<void> {
		const requests = await tx.request.findMany({
			where: { customerId: { in: this.customerIds } },
			select: { id: true },
		})
		const requestIds = requests.map(request => request.id)

		await tx.requestEvent.deleteMany({ where: { requestId: { in: requestIds } } })
		await tx.requestResource.deleteMany({ where: { requestId: { in: requestIds } } })
		await tx.request.deleteMany({ where: { id: { in: requestIds } } })
	}
}
