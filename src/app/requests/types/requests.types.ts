import type { CursorPayload } from '@/types/cursor.types'
import type { RequestActor, RequestStatus } from '@prisma/client'
import type { RegionView } from '@/app/catalog/regions/types/region.types'
import type { ProductView } from '@/app/catalog/products/types/product.types'

export interface SubmitInput {
	productSku: string
	regionCode: string
	quantity: bigint
	reservationTtlSeconds?: number
	idempotencyKey: string
}

export interface RequestView {
	id: string
	status: RequestStatus
	productSku: string
	regionCode: string
	quantity: bigint
	expiry: Date | null
	reasonCode: string | null
	createdAt: Date
	updatedAt: Date
}

export interface SubmitResult {
	request: RequestView
	replayed: boolean
}

export interface RequestFilters {
	status?: RequestStatus
	productSku?: string
	since?: Date
}

export type RequestListPagination =
	| { mode: 'cursor', cursor?: CursorPayload, limit: number }
	| { mode: 'offset', offset: number, limit: number }

export interface CursorPage {
	mode: 'cursor'
	nextCursor: string | null
	hasMore: boolean
}

export interface OffsetPage {
	mode: 'offset'
	limit: number
	offset: number
	total: number
}

export interface RequestListResult {
	items: RequestView[]
	page: CursorPage | OffsetPage
}

export interface RequestEventView {
	id: string
	fromStatus: RequestStatus | null
	toStatus: RequestStatus
	actor: RequestActor
	reason: string | null
	occurredAt: Date
}

/** One expanded bundle line, in the resource's base unit. */
export interface BundleExpansionLine {
	resourceId: string
	quantity: bigint
}

export interface RequestResourceView {
	resourceId: string
	quantity: bigint
}

/** Internal record: adds ownership/keys to the public view. */
export interface RequestRecord extends RequestView {
	customerId: string
	productId: string
	regionId: string
	payloadHash: string
}

/** Write shape for a successful submit: the snapshot is written with the request. */
export interface CreateReservedInput {
	customerId: string
	productId: string
	regionId: string
	quantity: bigint
	idempotencyKey: string
	payloadHash: string
	expiry: Date
	expansion: BundleExpansionLine[]
}

/**
 * * One status-preconditioned transition out of Reserved. `requireExpired` adds
 * * by owner decision (ADR 0022) because application access is ORM-only.
 */
export interface TransitionInput {
	id: string
	customerId?: string
	toStatus: RequestStatus
	actor: RequestActor
	requireExpired: boolean
	now: Date
}

/** Write shape for a rejected submit: no expiry and no snapshot rows. */
export interface CreateRejectedInput {
	customerId: string
	productId: string
	regionId: string
	quantity: bigint
	idempotencyKey: string
	payloadHash: string
	reasonCode: string
}

export interface ListRequestsParams {
	customerId: string
	filters: RequestFilters
	pagination: RequestListPagination
}

/** Everything one submit attempt needs after the catalog lookups. */
export interface SubmitContext {
	customerId: string
	input: SubmitInput
	product: ProductView
	region: RegionView
	hash: string
	ttlSeconds: number
}
