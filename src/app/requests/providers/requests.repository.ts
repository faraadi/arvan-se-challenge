import { Inject, Injectable } from '@nestjs/common'

import { encodeCursor } from '@/lib/utils/cursor'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { Prisma } from '@prisma/client'
import type { CursorPayload } from '@/types/cursor.types'
import type {
	CreateRejectedInput,
	CreateReservedInput,
	ListRequestsParams,
	RequestEventView,
	RequestFilters,
	RequestListResult,
	RequestRecord,
	RequestResourceView,
	TransitionInput,
} from '@/app/requests/types/requests.types'

const RECORD_SELECT = {
	id: true,
	quantity: true,
	status: true,
	expiry: true,
	reasonCode: true,
	customerId: true,
	productId: true,
	regionId: true,
	payloadHash: true,
	createdAt: true,
	updatedAt: true,
	product: { select: { sku: true } },
	region: { select: { code: true } },
} satisfies Prisma.RequestSelect

const EVENT_SELECT = {
	id: true,
	fromStatus: true,
	toStatus: true,
	actor: true,
	reason: true,
	occurredAt: true,
} satisfies Prisma.RequestEventSelect

const ORDER_BY: Prisma.RequestOrderByWithRelationInput[] = [
	{ createdAt: 'desc' },
	{ id: 'desc' },
]

type RequestRow = Prisma.RequestGetPayload<{ select: typeof RECORD_SELECT }>
type EventRow = Prisma.RequestEventGetPayload<{ select: typeof EVENT_SELECT }>

/** The repository returns records; the service strips ownership before serving. */
interface RequestRecordListResult {
	items: RequestRecord[]
	page: RequestListResult['page']
}

function toRecord(row: RequestRow): RequestRecord {
	return {
		id: row.id,
		status: row.status,
		productSku: row.product.sku,
		regionCode: row.region.code,
		quantity: row.quantity,
		expiry: row.expiry,
		reasonCode: row.reasonCode,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		customerId: row.customerId,
		productId: row.productId,
		regionId: row.regionId,
		payloadHash: row.payloadHash,
	}
}

function toEventView(row: EventRow): RequestEventView {
	return {
		id: row.id,
		fromStatus: row.fromStatus,
		toStatus: row.toStatus,
		actor: row.actor,
		reason: row.reason,
		occurredAt: row.occurredAt,
	}
}

function listWhere(customerId: string, filters: RequestFilters): Prisma.RequestWhereInput {
	const where: Prisma.RequestWhereInput = { customerId }

	if (filters.status !== undefined) {
		where.status = filters.status
	}

	if (filters.productSku !== undefined) {
		where.product = { sku: filters.productSku }
	}

	if (filters.since !== undefined) {
		where.createdAt = { gte: filters.since }
	}

	return where
}

/**
 * The transition guard. A Request leaves Reserved at most once: the id scopes
 * one row, the status is the precondition, an optional customer id prevents a
 * foreign caller from transitioning it, and the expiry deadline gates the
 * System-driven transition. The deadline comparison runs in SQL, but `input.now`
 * is application-supplied by owner decision (ADR 0022).
 */
function transitionWhere(input: TransitionInput): Prisma.RequestWhereInput {
	const where: Prisma.RequestWhereInput = { id: input.id, status: 'RESERVED' }

	if (input.customerId !== undefined) {
		where.customerId = input.customerId
	}

	if (input.requireExpired) {
		where.expiry = { lte: input.now }
	}

	return where
}

/** Keyset anchor: strictly after `(createdAt, id)` in the descending order. */
function cursorAnchor(cursor: CursorPayload): Prisma.RequestWhereInput {
	return {
		OR: [
			{ createdAt: { lt: cursor.createdAt } },
			{ createdAt: cursor.createdAt, id: { lt: cursor.id } },
		],
	}
}

/**
 * The only data-access point for `requests`, `request_resources`, and
 * `request_events`. Every write runs on the caller's transaction so the submit
 * orchestration keeps one transaction boundary and the global lock order.
 */
@Injectable()
export class RequestsRepository {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
	) {}

	findByIdempotencyKey(
		tx: Prisma.TransactionClient,
		customerId: string,
		idempotencyKey: string,
	): Promise<RequestRecord | null> {
		return this.findUnique(tx, {
			customerId_idempotencyKey: { customerId, idempotencyKey },
		})
	}

	findById(tx: Prisma.TransactionClient, id: string): Promise<RequestRecord | null> {
		return this.findUnique(tx, { id })
	}

	createReserved(
		tx: Prisma.TransactionClient,
		input: CreateReservedInput,
	): Promise<RequestRecord> {
		return tx.request
			.create({
				data: {
					customerId: input.customerId,
					productId: input.productId,
					regionId: input.regionId,
					quantity: input.quantity,
					idempotencyKey: input.idempotencyKey,
					payloadHash: input.payloadHash,
					status: 'RESERVED',
					reasonCode: null,
					expiry: input.expiry,
					resources: {
						create: input.expansion.map(line => ({
							resourceId: line.resourceId,
							quantity: line.quantity,
						})),
					},
					events: {
						create: {
							fromStatus: null,
							toStatus: 'RESERVED',
							actor: 'CUSTOMER',
						},
					},
				},
				select: RECORD_SELECT,
			})
			.then(toRecord)
	}

	createRejected(
		tx: Prisma.TransactionClient,
		input: CreateRejectedInput,
	): Promise<RequestRecord> {
		return tx.request
			.create({
				data: {
					customerId: input.customerId,
					productId: input.productId,
					regionId: input.regionId,
					quantity: input.quantity,
					idempotencyKey: input.idempotencyKey,
					payloadHash: input.payloadHash,
					status: 'REJECTED',
					reasonCode: input.reasonCode,
					expiry: null,
					events: {
						create: {
							fromStatus: null,
							toStatus: 'REJECTED',
							actor: 'CUSTOMER',
							reason: input.reasonCode,
						},
					},
				},
				select: RECORD_SELECT,
			})
			.then(toRecord)
	}

	/**
	 * The status-preconditioned guard: count 1 wins the transition, count 0 is a
	 * terminal row, a lost race, or an expired deadline not yet reached. The
	 * event is written only by the winner, in the caller's transaction — one
	 * transition, one event, all or none.
	 */
	async transition(tx: Prisma.TransactionClient, input: TransitionInput): Promise<boolean> {
		const { count } = await tx.request.updateMany({
			where: transitionWhere(input),
			data: { status: input.toStatus },
		})

		if (count !== 1) {
			return false
		}

		await tx.requestEvent.create({
			data: {
				requestId: input.id,
				fromStatus: 'RESERVED',
				toStatus: input.toStatus,
				actor: input.actor,
				reason: null,
			},
		})

		return true
	}

	/** Gate 4 input: Reserved and Confirmed both count as Active Requests. */
	countActive(
		tx: Prisma.TransactionClient,
		customerId: string,
		productId: string,
	): Promise<number> {
		return tx.request.count({
			where: { customerId, productId, status: { in: ['RESERVED', 'CONFIRMED'] } },
		})
	}

	resourcesFor(
		tx: Prisma.TransactionClient,
		requestId: string,
	): Promise<RequestResourceView[]> {
		return tx.requestResource.findMany({
			where: { requestId },
			select: { resourceId: true, quantity: true },
		})
	}

	async list(
		tx: Prisma.TransactionClient,
		params: ListRequestsParams,
	): Promise<RequestRecordListResult> {
		const where = listWhere(params.customerId, params.filters)

		if (params.pagination.mode === 'offset') {
			return this.listOffset(tx, where, params.pagination)
		}

		return this.listCursor(tx, where, params.pagination)
	}

	async events(tx: Prisma.TransactionClient, requestId: string): Promise<RequestEventView[]> {
		const rows = await tx.requestEvent.findMany({
			where: { requestId },
			orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
			select: EVENT_SELECT,
		})

		return rows.map(toEventView)
	}

	private async findUnique(
		tx: Prisma.TransactionClient,
		where: Prisma.RequestWhereUniqueInput,
	): Promise<RequestRecord | null> {
		const row = await tx.request.findUnique({ where, select: RECORD_SELECT })

		return row === null ? null : toRecord(row)
	}

	private async listCursor(
		tx: Prisma.TransactionClient,
		where: Prisma.RequestWhereInput,
		pagination: { cursor?: CursorPayload, limit: number },
	): Promise<RequestRecordListResult> {
		const scoped = pagination.cursor === undefined
			? where
			: { ...where, ...cursorAnchor(pagination.cursor) }

		const rows = await tx.request.findMany({
			where: scoped,
			orderBy: ORDER_BY,
			take: pagination.limit + 1,
			select: RECORD_SELECT,
		})

		const hasMore = rows.length > pagination.limit
		const page = hasMore ? rows.slice(0, pagination.limit) : rows
		const last = page.at(-1)
		const nextCursor = hasMore && last !== undefined
			? encodeCursor({ createdAt: last.createdAt, id: last.id })
			: null

		return {
			items: page.map(toRecord),
			page: { mode: 'cursor', nextCursor, hasMore },
		}
	}

	private async listOffset(
		tx: Prisma.TransactionClient,
		where: Prisma.RequestWhereInput,
		pagination: { offset: number, limit: number },
	): Promise<RequestRecordListResult> {
		const total = await tx.request.count({ where })
		const rows = await tx.request.findMany({
			where,
			orderBy: ORDER_BY,
			skip: pagination.offset,
			take: pagination.limit,
			select: RECORD_SELECT,
		})

		return {
			items: rows.map(toRecord),
			page: {
				mode: 'offset',
				limit: pagination.limit,
				offset: pagination.offset,
				total,
			},
		}
	}
}
