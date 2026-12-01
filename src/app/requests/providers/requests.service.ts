import { timingSafeEqual } from 'node:crypto'

import { ConfigService } from '@nestjs/config'
import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { ContractsService } from '@/app/contracts/providers/contracts.service'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { OfferingsService } from '@/app/catalog/offerings/providers/offerings.service'
import { CAPACITY_CONSTRAINT_PATTERN, IDEMPOTENCY_KEY_FIELDS, REJECTION_CODES, TX_OPTIONS, UNIQUE_VIOLATION_CODE } from '@/app/requests/requests.constant'
import { effectiveTtlSeconds, isConstraintViolation, isTransientError, messageOf, payloadHash, stringField, withRetry } from '@/app/requests/utils/requests.utils'

import type { ErrorCode } from '@/lib/utils/error-codes'
import type { Prisma, RequestStatus } from '@prisma/client'
import type { RegionView } from '@/app/catalog/regions/types/region.types'
import type { ProductView } from '@/app/catalog/products/types/product.types'
import type {
	BundleExpansionLine,
	SubmitContext,
	RequestEventView,
	RequestFilters,
	RequestListPagination,
	RequestListResult,
	RequestRecord,
	RequestView,
	SubmitInput,
	SubmitResult,
	TransitionInput,
} from '@/app/requests/types/requests.types'

/**
 * Owns the Request aggregate. Submit is one logical flow: replay check first,
 * the static gates, then a single transaction that reserves the contract row,
 * counts active requests, reserves the bundle, and writes the Request, its
 * snapshot, and the opening event. Every gate failure persists a Rejected
 * outcome in a fresh transaction (ADR 0009, ADR 0014), and a lost idempotency
 * race replays the winner instead of failing.
 */
@Injectable()
export class RequestsService {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Inject(RequestsRepository) private readonly requests: RequestsRepository,
		@Inject(ProductsService) private readonly products: ProductsService,
		@Inject(RegionsService) private readonly regions: RegionsService,
		@Inject(OfferingsService) private readonly offerings: OfferingsService,
		@Inject(CapacityService) private readonly capacity: CapacityService,
		@Inject(ContractsService) private readonly contracts: ContractsService,
		@Inject(MetricsService) private readonly metrics: MetricsService,
		@Inject(ConfigService) private readonly configService: ConfigService,
	) {}

	/** Reserve a product bundle, persist a justified rejection, or replay the stored outcome for the same key. */
	submit(customerId: string, input: SubmitInput): Promise<SubmitResult> {
		return withRetry(() => this.submitOnce(customerId, input))
	}

	/**
	 * Reserved → Confirmed for the owning customer, or a terminal conflict.
	 * Lazy expiry runs first (ADR 0022 application clock): a deadline-passed
	 * reservation is deterministically Expired — counters released — before
	 * the customer action lands, so the action reads the settled state.
	 */
	async confirm(customerId: string, id: string): Promise<RequestView> {
		return withRetry(async () => {
			await this.lazyExpire(id)

			return this.transitionOrConflict({
				id,
				customerId,
				toStatus: 'CONFIRMED',
				actor: 'CUSTOMER',
				requireExpired: false,
				now: new Date(),
			})
		})
	}

	/** Reserved → Cancelled for the owning customer, releasing the reservation. */
	async cancel(customerId: string, id: string): Promise<RequestView> {
		return withRetry(async () => {
			await this.lazyExpire(id)

			return this.transitionOrConflict({
				id,
				customerId,
				toStatus: 'CANCELLED',
				actor: 'CUSTOMER',
				requireExpired: false,
				now: new Date(),
			})
		})
	}

	/**
	 * Reserved → Expired, only once the deadline has passed — the sweep's claim
	 * and the lazy read's trigger. The deadline is compared in SQL against this
	 * instance's clock (ADR 0022).
	 */
	async expireOne(id: string): Promise<boolean> {
		return withRetry(async () => {
			const record = await this.applyTransition({
				id,
				toStatus: 'EXPIRED',
				actor: 'SYSTEM',
				requireExpired: true,
				now: new Date(),
			})

			return record !== null
		})
	}

	/** Read one request. A stale Reserved row is expired first, best-effort, so the returned status always reflects the deadline. */
	async get(customerId: string, id: string): Promise<RequestView> {
		const record = await this.owned(customerId, id)

		if (!this.isStale(record)) {
			return this.toView(record)
		}

		await this.lazyExpire(id)

		return this.toView(await this.owned(customerId, id))
	}

	/** The customer's request history, scoped and paginated; reads never mutate. */
	async list(
		customerId: string,
		filters: RequestFilters,
		pagination: RequestListPagination,
	): Promise<RequestListResult> {
		const result = await this.requests.list(this.prisma, { customerId, filters, pagination })

		return { ...result, items: result.items.map(row => this.toView(row)) }
	}

	/** The ordered event log of an owned request — the explainable timeline. */
	async events(customerId: string, id: string): Promise<RequestEventView[]> {
		await this.owned(customerId, id)

		return this.requests.events(this.prisma, id)
	}

	private async submitOnce(customerId: string, input: SubmitInput): Promise<SubmitResult> {
		const ttlSeconds = effectiveTtlSeconds(
			input.reservationTtlSeconds,
			this.configService.getOrThrow<number>('reservations.defaultTtlSeconds'),
		)
		const hash = payloadHash(input.productSku, input.regionCode, input.quantity, ttlSeconds)

		const existing = await this.requests.findByIdempotencyKey(
			this.prisma,
			customerId,
			input.idempotencyKey,
		)

		if (existing !== null) {
			return this.replay(existing, hash)
		}

		const product = await this.products.getProductWithBundle(input.productSku)
		const region = await this.regions.getRegionByCode(input.regionCode)
		const context: SubmitContext = { customerId, input, product, region, hash, ttlSeconds }

		const staticReason = await this.staticRejection(product, region, input.quantity)

		if (staticReason !== null) {
			return this.reject(context, staticReason)
		}

		try {
			const record = await this.reserve(context)

			return { request: this.toView(record), replayed: false }
		}
		catch (error) {
			return this.recover(context, error)
		}
	}

	/**
	 * Gates 1–2, plain advisory reads before the transaction (allocation
	 * algorithm step 2). The first failure fixes the rejection reason.
	 */
	private async staticRejection(
		product: ProductView,
		region: RegionView,
		quantity: bigint,
	): Promise<ErrorCode | null> {
		if (!product.isActive) {
			return 'PRODUCT_INACTIVE'
		}

		if (!await this.offerings.offeringExists(product.id, region.id)) {
			return 'NOT_OFFERED_IN_REGION'
		}

		const pools = product.resources.map(line => ({
			resourceId: line.resourceId,
			regionId: region.id,
		}))

		if (!await this.capacity.poolsExist(pools)) {
			return 'CAPACITY_POOL_MISSING'
		}

		if (quantity % product.increment !== 0n) {
			return 'QUANTITY_NOT_MULTIPLE'
		}

		if (quantity > product.maxPerRequest) {
			return 'EXCEEDS_MAX_PER_REQUEST'
		}

		return null
	}

	/** Gates 3–6 in one transaction, in the global lock order: contract row, capacity pools, then the Request rows. */
	private reserve(context: SubmitContext): Promise<RequestRecord> {
		const { customerId, input, product, region, hash, ttlSeconds } = context

		return this.prisma.$transaction(async (tx) => {
			const contract = await this.contracts.reserveContract(tx, {
				customerId,
				productId: product.id,
				qty: input.quantity,
			})

			const active = await this.requests.countActive(tx, customerId, product.id)

			if (contract.maxPerCustomer !== null && active >= contract.maxPerCustomer) {
				throw new AppException('ACTIVE_REQUEST_CAP_REACHED')
			}

			// Snapshot the live bundle now: later catalog edits never change what
			// this request holds (ADR 0005).
			const expansion: BundleExpansionLine[] = product.resources.map(line => ({
				resourceId: line.resourceId,
				quantity: line.quantityPerUnit * input.quantity,
			}))

			await this.capacity.reserveBundle(tx, expansion.map(line => ({
				resourceId: line.resourceId,
				regionId: region.id,
				qty: line.quantity,
			})))

			return this.requests.createReserved(tx, {
				customerId,
				productId: product.id,
				regionId: region.id,
				quantity: input.quantity,
				idempotencyKey: input.idempotencyKey,
				payloadHash: hash,
				expiry: new Date(Date.now() + ttlSeconds * 1000),
				expansion,
			})
		}, TX_OPTIONS)

		this.metrics.recordTransition('reserved')
	}

	/** A failed submit transaction has already aborted, so a gate outcome is persisted in a fresh transaction; a lost race replays the winner. */
	private async recover(context: SubmitContext, error: unknown): Promise<SubmitResult> {
		const reason = this.rejectionReason(error)

		if (reason !== null) {
			return this.reject(context, reason)
		}

		const arbitration = await this.arbitrate(context, error)

		if (arbitration !== null) {
			return arbitration
		}

		throw error
	}

	private async reject(context: SubmitContext, reasonCode: ErrorCode): Promise<SubmitResult> {
		try {
			const record = await this.prisma.$transaction(
				tx => this.requests.createRejected(tx, {
					customerId: context.customerId,
					productId: context.product.id,
					regionId: context.region.id,
					quantity: context.input.quantity,
					idempotencyKey: context.input.idempotencyKey,
					payloadHash: context.hash,
					reasonCode,
				}),
				TX_OPTIONS,
			)

			this.metrics.recordTransition('rejected')

			return { request: this.toView(record), replayed: false }
		}
		catch (error) {
			const arbitration = await this.arbitrate(context, error)

			if (arbitration !== null) {
				return arbitration
			}

			throw error
		}
	}

	/**
	 * The same-key race loser re-reads the winner and replays it when the terms
	 * match, conflicts otherwise. An unrelated unique violation stays an error.
	 */
	private async arbitrate(
		context: SubmitContext,
		error: unknown,
	): Promise<SubmitResult | null> {
		if (!this.isIdempotencyKeyViolation(error)) {
			return null
		}

		const winner = await this.requests.findByIdempotencyKey(
			this.prisma,
			context.customerId,
			context.input.idempotencyKey,
		)

		return winner === null ? null : this.replay(winner, context.hash)
	}

	/** One transition transaction, in the global lock order: the Request guard and event first, then the contract row, then the capacity rows. */
	private async applyTransition(input: TransitionInput): Promise<RequestRecord | null> {
		return this.prisma.$transaction(async (tx) => {
			const won = await this.requests.transition(tx, input)

			if (!won) {
				return null
			}

			const record = await this.requests.findById(tx, input.id)

			if (record === null) {
				throw new AppException('INTERNAL_ERROR')
			}

			await this.shiftCounters(tx, record, input.toStatus)

			return record
		}, TX_OPTIONS)

		this.metrics.recordTransition(input.toStatus.toLowerCase())
	}

	/**
	 * Quantities come from the snapshot taken at submit, never the live bundle
	 * (ADR 0005); the request row supplies the contract and region identity.
	 */
	private async shiftCounters(
		tx: Prisma.TransactionClient,
		record: RequestRecord,
		toStatus: RequestStatus,
	): Promise<void> {
		const usage = {
			customerId: record.customerId,
			productId: record.productId,
			qty: record.quantity,
		}
		const items = (await this.requests.resourcesFor(tx, record.id)).map(line => ({
			resourceId: line.resourceId,
			regionId: record.regionId,
			qty: line.quantity,
		}))

		if (toStatus === 'CONFIRMED') {
			await this.contracts.commitContractUsage(tx, usage)
			await this.capacity.commitReservation(tx, items)

			return
		}

		await this.contracts.releaseContractUsage(tx, usage)
		await this.capacity.releaseReservation(tx, items)
	}

	/** A lost guard means a terminal row or a foreign id — never a silent success. */
	private async transitionOrConflict(
		input: TransitionInput & { customerId: string },
	): Promise<RequestView> {
		const record = await this.applyTransition(input)

		if (record !== null) {
			return this.toView(record)
		}

		const current = await this.requests.findById(this.prisma, input.id)

		if (current?.customerId !== input.customerId) {
			throw new AppException('NOT_FOUND')
		}

		throw new AppException('TERMINAL_STATE_CONFLICT', { data: { status: current.status } })
	}

	/** Ownership gate: a foreign or unknown id is indistinguishable from absent. */
	private async owned(customerId: string, id: string): Promise<RequestRecord> {
		const record = await this.requests.findById(this.prisma, id)

		if (record?.customerId !== customerId) {
			throw new AppException('NOT_FOUND')
		}

		return record
	}

	/**
	 * Best-effort lazy expiry: a transient failure leaves the row Reserved for
	 * the sweep, which owns the retry; a real bug must not be hidden.
	 */
	private async lazyExpire(id: string): Promise<void> {
		try {
			await this.expireOne(id)
		}
		catch (error) {
			if (!isTransientError(error)) {
				throw error
			}
		}
	}

	/** Strips the ownership/keys the public view must not expose. */
	private toView(record: RequestRecord): RequestView {
		const { customerId, productId, regionId, payloadHash: hash, ...view } = record

		return view
	}

	/** A Reserved request whose deadline has already passed at read time. */
	private isStale(record: RequestRecord): boolean {
		return record.status === 'RESERVED'
			&& record.expiry !== null
			&& record.expiry.getTime() <= Date.now()
	}

	private samePayloadHash(left: string, right: string): boolean {
		if (left.length !== right.length) {
			return false
		}

		return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
	}

	private replay(record: RequestRecord, hash: string): SubmitResult {
		if (!this.samePayloadHash(record.payloadHash, hash)) {
			throw new AppException('IDEMPOTENCY_CONFLICT')
		}

		this.metrics.recordIdempotentReplay()

		return { request: this.toView(record), replayed: true }
	}

	/**
	 * Every submit gate failure persists a Rejected outcome (ADR 0009). Other
	 * domain exceptions and unexpected database errors keep propagating.
	 */
	private rejectionReason(error: unknown): ErrorCode | null {
		if (error instanceof AppException && REJECTION_CODES.has(error.code)) {
			return error.code
		}

		return this.isCapacityExhaustion(error) ? 'INSUFFICIENT_CAPACITY' : null
	}

	/** Only a `23514` raised by the capacity relation is exhaustion (ADR 0014). */
	private isCapacityExhaustion(error: unknown): boolean {
		return isConstraintViolation(error) && CAPACITY_CONSTRAINT_PATTERN.test(messageOf(error))
	}

	/** The unique violation's target fields, in Prisma's array or comma-string form. */
	private targetFields(error: unknown): string[] {
		if (typeof error !== 'object' || error === null) {
			return []
		}

		const meta = (error as { meta?: unknown }).meta

		if (typeof meta !== 'object' || meta === null) {
			return []
		}

		const target = (meta as { target?: unknown }).target

		if (Array.isArray(target)) {
			return target.filter((field): field is string => typeof field === 'string')
		}

		if (typeof target === 'string') {
			return target.split(',').map(field => field.trim())
		}

		return []
	}

	/** Only the idempotency unique index arbitrates a race; another `P2002` is real. */
	private isIdempotencyKeyViolation(error: unknown): boolean {
		if (stringField(error, 'code') !== UNIQUE_VIOLATION_CODE) {
			return false
		}

		const fields = this.targetFields(error)

		return IDEMPOTENCY_KEY_FIELDS.every(field => fields.includes(field))
	}
}
