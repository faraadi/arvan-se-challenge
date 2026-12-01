import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { Prisma } from '@prisma/client'
import type { CapacityPoolKey, CapacityRow, ReservationItem } from '@/app/capacity/types/capacity.types'

interface CapacityCounters {
	allocated: bigint
	reserved: bigint
	total: bigint
}

function poolKey({ resourceId, regionId }: CapacityPoolKey): CapacityPoolKey {
	return { resourceId, regionId }
}

/** A zero count means no row matched — the pool is missing or misconfigured. */
function assertPoolExists(count: number): void {
	if (count === 0) {
		throw new AppException('CAPACITY_POOL_MISSING')
	}
}

/**
 * Defensive assertion after the atomic increment. Exhaustion itself is the
 * database CHECK's job (ADR 0014); this read-back only catches a corrupted row.
 */
function assertInvariants(row: CapacityCounters | null): void {
	if (row === null) {
		throw new AppException('CAPACITY_POOL_MISSING')
	}

	if (row.reserved < 0n || row.allocated < 0n || row.reserved + row.allocated > row.total) {
		throw new AppException('INTERNAL_ERROR', {
			cause: new Error(
				`capacity invariant violated: total=${row.total} reserved=${row.reserved} allocated=${row.allocated}`,
			),
		})
	}
}

/**
 * The `capacity` table's only data-access point. Writes follow
 * increment-then-verify (ADR 0014): an unconditional ORM increment takes the
 * row lock, the CHECK constraint rejects over-allocation, and a read-back
 * asserts the stored invariant. Prisma errors are deliberately not caught or
 * translated — a `23514` constraint violation must reach the orchestrator.
 */
@Injectable()
export class CapacityRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	async reserve(tx: Prisma.TransactionClient, item: ReservationItem): Promise<void> {
		const { count } = await tx.capacity.updateMany({
			where: poolKey(item),
			data: { reserved: { increment: item.qty } },
		})
		assertPoolExists(count)

		const row = await tx.capacity.findUnique({
			where: { resourceId_regionId: poolKey(item) },
			select: { total: true, reserved: true, allocated: true },
		})
		assertInvariants(row)
	}

	async commit(tx: Prisma.TransactionClient, item: ReservationItem): Promise<void> {
		const { count } = await tx.capacity.updateMany({
			where: poolKey(item),
			data: {
				reserved: { decrement: item.qty },
				allocated: { increment: item.qty },
			},
		})
		assertPoolExists(count)
	}

	async release(tx: Prisma.TransactionClient, item: ReservationItem): Promise<void> {
		const { count } = await tx.capacity.updateMany({
			where: poolKey(item),
			data: { reserved: { decrement: item.qty } },
		})
		assertPoolExists(count)
	}

	/** How many of the given pools exist, in one query (submit gate 1). */
	countPools(keys: CapacityPoolKey[]): Promise<number> {
		return this.prisma.capacity.count({
			where: { OR: keys.map(key => poolKey(key)) },
		})
	}

	/** Capacity rows for one region; the caller joins catalog data in memory. */
	findByRegion(regionId: string): Promise<CapacityRow[]> {
		return this.prisma.capacity.findMany({
			where: { regionId },
			select: {
				resourceId: true,
				total: true,
				reserved: true,
				allocated: true,
			},
		})
	}
}
