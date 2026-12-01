import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { Prisma } from '@prisma/client'
import type { CustomerIdentity } from '@/lib/guards/auth.guard'
import type { ContractRow, ContractUsage } from '@/app/contracts/types/contracts.types'

function quotaKey({ customerId, productId }: ContractUsage): {
	customerId: string
	productId: string
} {
	return { customerId, productId }
}

/** A zero count means no contract row matched — the product is not in the allowlist. */
function assertQuotaRow(count: number): void {
	if (count === 0) {
		throw new AppException('NO_QUOTA_ROW')
	}
}

/**
 * The read-back is the ceiling's enforcement: the quota row deliberately has no
 * CHECK constraint, because grandfathered usage may legitimately stand above a
 * lowered ceiling (ADR 0006). Only new reservations reach this check.
 */
function assertWithinCeiling(row: ContractRow | null): asserts row is ContractRow {
	if (row === null) {
		throw new AppException('NO_QUOTA_ROW')
	}

	if (row.reserved + row.allocated > row.ceiling) {
		throw new AppException('QUOTA_CEILING_EXCEEDED')
	}
}

/**
 * The only data-access point for the `customers` and `quotas` tables. Writes
 * follow increment-then-verify (ADR 0014): the unconditional ORM increment
 * takes the row lock, serializing every submit for the same (customer,
 * product), and the in-transaction read-back verifies the ceiling. Commit and
 * release never read the ceiling — existing usage above a lowered ceiling still
 * transitions normally (grandfathering, ADR 0006).
 */
@Injectable()
export class ContractsRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	/** Identity lookup by the SHA-256 hex digest — the raw key never reaches the database. */
	findByApiKeyHash(apiKeyHash: string): Promise<CustomerIdentity | null> {
		return this.prisma.customer.findUnique({
			where: { apiKeyHash },
			select: { id: true, name: true },
		})
	}

	async reserve(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<ContractRow> {
		const { count } = await tx.quota.updateMany({
			where: quotaKey(usage),
			data: { reserved: { increment: usage.qty } },
		})
		assertQuotaRow(count)

		const row = await tx.quota.findUnique({
			where: { customerId_productId: quotaKey(usage) },
			select: {
				ceiling: true,
				maxPerCustomer: true,
				reserved: true,
				allocated: true,
			},
		})
		assertWithinCeiling(row)

		return row
	}

	async commit(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<void> {
		const { count } = await tx.quota.updateMany({
			where: quotaKey(usage),
			data: {
				reserved: { decrement: usage.qty },
				allocated: { increment: usage.qty },
			},
		})
		assertQuotaRow(count)
	}

	async release(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<void> {
		const { count } = await tx.quota.updateMany({
			where: quotaKey(usage),
			data: { reserved: { decrement: usage.qty } },
		})
		assertQuotaRow(count)
	}
}
