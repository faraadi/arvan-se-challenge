import { createHash, randomInt, timingSafeEqual } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { reservationsConfig } from '@/configs/reservations.config'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { ContractsService } from '@/app/contracts/providers/contracts.service'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RequestsRepository } from '@/app/requests/providers/requests.repository'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { OfferingsService } from '@/app/catalog/offerings/providers/offerings.service'

import type { ErrorCode } from '@/lib/utils/error-codes'
import type { Prisma, RequestStatus } from '@prisma/client'
import type { ReservationsConfig } from '@/configs/reservations.config'
import type { RegionView } from '@/app/catalog/regions/types/region.types'
import type { ProductView } from '@/app/catalog/products/types/product.types'
import type {
	BundleExpansionLine,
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
 * Interactive-transaction budget: a lock wait on a busy contract or capacity
 * row, plus the bundle writes, fits comfortably; a runaway transaction does not.
 */
export const TX_OPTIONS = { maxWait: 20_000, timeout: 30_000 }

/** In-request retry budget for transient database failures (ADR 0013). */
export const RETRY_ATTEMPTS = 3

/**
 * Transient failures only. `40P01`/`40001` are the PostgreSQL deadlock and
 * serialization SQLSTATEs; `P2034` is Prisma's write-conflict/deadlock verdict
 * for interactive transactions; `P1001`/`P1002`/`P1008`/`P1017` are connection
 * loss; `P2024` is a pool-acquire timeout caused by connection pressure. The
 * capacity CHECK (`23514`) and every `AppException` are deterministic and never
 * enter this set.
 */
const RETRYABLE_CODES = new Set([
	'40001',
	'40P01',
	'P1001',
	'P1002',
	'P1008',
	'P1017',
	'P2024',
	'P2034',
])

const CONSTRAINT_VIOLATION_CODE = '23514'

const UNIQUE_VIOLATION_CODE = 'P2002'

/** The `(customer_id, idempotency_key)` unique index, as Prisma names it in `meta.target`. */
const IDEMPOTENCY_KEY_FIELDS = ['customer_id', 'idempotency_key']

/**
 * Capacity exhaustion surfaces as the capacity CHECK (ADR 0014). The query
 * engine reports it as an unknown-request error with the SQLSTATE and
 * constraint name only in the message, so the classifier matches that shape —
 * never a blanket `23514`.
 */
const CAPACITY_CONSTRAINT_PATTERN = /capacity_within_total_check|relation \\?"capacity\\?"/

const SQL_STATE_IN_MESSAGE = /\bcode: "([0-9A-Z]{5})"/

const CONNECTION_LOSS_MESSAGE
	= /connection (?:closed|reset|lost|refused|terminated)|(?:closed|reset|lost|terminated) the connection|ECONNRESET|ECONNREFUSED|ETIMEDOUT/i

/** Domain gate failures that persist a Rejected outcome instead of throwing. */
const REJECTION_CODES = new Set<ErrorCode>([
	'NO_QUOTA_ROW',
	'QUOTA_CEILING_EXCEEDED',
	'ACTIVE_REQUEST_CAP_REACHED',
	'CAPACITY_POOL_MISSING',
])

function stringField(value: unknown, key: string): string | null {
	if (typeof value !== 'object' || value === null) {
		return null
	}

	const field = (value as Record<string, unknown>)[key]

	return typeof field === 'string' ? field : null
}

/**
 * Prisma surfaces a raw PostgreSQL SQLSTATE either as the error's own code
 * (driver adapters) or under `meta.code` / `meta.database_error` (query engine).
 */
function codeFromMeta(error: unknown): string | null {
	if (typeof error !== 'object' || error === null) {
		return null
	}

	const meta = (error as { meta?: unknown }).meta

	if (typeof meta !== 'object' || meta === null) {
		return null
	}

	const code = (meta as { code?: unknown }).code

	if (typeof code === 'string') {
		return code
	}

	const databaseError = (meta as { database_error?: unknown }).database_error

	if (typeof databaseError === 'string') {
		return /\b\d{5}\b/.exec(databaseError)?.[0] ?? null
	}

	return null
}

function messageOf(error: unknown): string {
	if (error instanceof Error) {
		return error.message
	}

	return typeof error === 'string' ? error : ''
}

/**
 * The query engine reports a raw SQLSTATE (the CHECK violation, a deadlock) as
 * `PrismaClientUnknownRequestError` with no `code`/`meta`: the SQLSTATE appears
 * only in the rendered message (`PostgresError { code: "23514", ... }`).
 */
function sqlStateOf(error: unknown): string | null {
	const code = stringField(error, 'code')

	if (code !== null && /^\d{5}$/.test(code)) {
		return code
	}

	return codeFromMeta(error) ?? SQL_STATE_IN_MESSAGE.exec(messageOf(error))?.[1] ?? null
}

function isConstraintViolation(error: unknown): boolean {
	return sqlStateOf(error) === CONSTRAINT_VIOLATION_CODE
}

/**
 * The capacity CHECK is the enforcement of gate 6 (ADR 0014). Only a `23514`
 * raised by the capacity relation is exhaustion; any other `23514` is a bug and
 * keeps propagating.
 */
function isCapacityExhaustion(error: unknown): boolean {
	return isConstraintViolation(error) && CAPACITY_CONSTRAINT_PATTERN.test(messageOf(error))
}

/** The unique violation's target fields, in Prisma's array or comma-string form. */
function targetFields(error: unknown): string[] {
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

/**
 * Only the `(customer_id, idempotency_key)` unique index can be arbitrated as
 * an idempotency race; another `P2002` is a real error, never a replay.
 */
function isIdempotencyKeyViolation(error: unknown): boolean {
	if (stringField(error, 'code') !== UNIQUE_VIOLATION_CODE) {
		return false
	}

	const fields = targetFields(error)

	return IDEMPOTENCY_KEY_FIELDS.every(field => fields.includes(field))
}

/**
 * Every submit gate failure persists a Rejected outcome (ADR 0009). Other
 * domain exceptions and unexpected database errors keep propagating.
 */
function rejectionReason(error: unknown): ErrorCode | null {
	if (error instanceof AppException && REJECTION_CODES.has(error.code)) {
		return error.code
	}

	return isCapacityExhaustion(error) ? 'INSUFFICIENT_CAPACITY' : null
}

/**
 * Retryable = deadlock, serialization failure, Prisma write conflict, or
 * connection loss. Deterministic outcomes — constraint violations (the capacity
 * CHECK), domain exceptions, and ordinary bugs — are surfaced immediately.
 */
export function isTransientError(error: unknown): boolean {
	if (error instanceof AppException) {
		return false
	}

	if (isConstraintViolation(error)) {
		return false
	}

	const codes = [stringField(error, 'code'), codeFromMeta(error), sqlStateOf(error)]

	if (codes.some(code => code !== null && RETRYABLE_CODES.has(code))) {
		return true
	}

	return CONNECTION_LOSS_MESSAGE.test(messageOf(error))
}

function backoffDelayMs(attempt: number): number {
	const ceiling = 10 * 2 ** (attempt - 1)

	return ceiling + randomInt(ceiling)
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
}

/**
 * Retries a whole logical flow. Every attempt re-runs the same deterministic
 * increment-then-verify: either it still passes or the outcome is settled.
 */
export async function withRetry<T>(operation: () => Promise<T>): Promise<T> {
	let attempt = 1

	for (;;) {
		try {
			return await operation()
		}
		catch (error) {
			if (attempt >= RETRY_ATTEMPTS || !isTransientError(error)) {
				throw error
			}

			await sleep(backoffDelayMs(attempt))
			attempt += 1
		}
	}
}

/**
 * A requested TTL only shortens the reservation; absent, non-positive, or
 * longer-than-default values all fall back to the configured default.
 */
export function effectiveTtlSeconds(
	requested: number | undefined,
	defaultTtlSeconds: number,
): number {
	if (requested === undefined || requested <= 0 || requested >= defaultTtlSeconds) {
		return defaultTtlSeconds
	}

	return requested
}

/**
 * SHA-256 over the effective terms. Two submits with the same key replay only
 * when the product, region, quantity, and effective TTL all match.
 */
export function payloadHash(
	productSku: string,
	regionCode: string,
	quantity: bigint,
	ttlSeconds: number,
): string {
	const terms = JSON.stringify([productSku, regionCode, quantity.toString(), ttlSeconds])

	return createHash('sha256').update(terms).digest('hex')
}

/** Strips the ownership/keys the public view must not expose. */
function toView(record: RequestRecord): RequestView {
	const { customerId, productId, regionId, payloadHash: hash, ...view } = record

	return view
}

/** A Reserved request whose deadline has already passed at read time. */
function isStale(record: RequestRecord): boolean {
	return record.status === 'RESERVED'
		&& record.expiry !== null
		&& record.expiry.getTime() <= Date.now()
}

/** Constant-time comparison of two SHA-256 hex digests. */
function samePayloadHash(left: string, right: string): boolean {
	if (left.length !== right.length) {
		return false
	}

	return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

function replay(record: RequestRecord, hash: string): SubmitResult {
	if (!samePayloadHash(record.payloadHash, hash)) {
		throw new AppException('IDEMPOTENCY_CONFLICT')
	}

	return { request: toView(record), replayed: true }
}

/** Everything one submit attempt needs after the catalog lookups. */
interface SubmitContext {
	customerId: string
	input: SubmitInput
	product: ProductView
	region: RegionView
	hash: string
	ttlSeconds: number
}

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
		@Inject(reservationsConfig.KEY) private readonly reservations: ReservationsConfig,
	) {}

	/**
	 * Reserve a product bundle, persist a justified rejection, or replay the
	 * outcome already stored for the `(customer, idempotency key)` pair. The
	 * whole flow is retried: a replay that races a commit, a catalog read, and
	 * the fresh rejection transaction all settle on the next attempt.
	 */
	submit(customerId: string, input: SubmitInput): Promise<SubmitResult> {
		return withRetry(() => this.submitOnce(customerId, input))
	}

	/** Reserved → Confirmed for the owning customer, or a terminal conflict. */
	confirm(customerId: string, id: string): Promise<RequestView> {
		return this.transitionOrConflict({
			id,
			customerId,
			toStatus: 'CONFIRMED',
			actor: 'CUSTOMER',
			requireExpired: false,
			now: new Date(),
		})
	}

	/** Reserved → Cancelled for the owning customer, releasing the reservation. */
	cancel(customerId: string, id: string): Promise<RequestView> {
		return this.transitionOrConflict({
			id,
			customerId,
			toStatus: 'CANCELLED',
			actor: 'CUSTOMER',
			requireExpired: false,
			now: new Date(),
		})
	}

	/**
	 * Reserved → Expired, only once the deadline has passed. Used by the sweep
	 * and the lazy read: `false` means another caller already settled the row,
	 * it was never Reserved, or it does not exist — never an error. The deadline
	 * is compared in SQL against this instance's clock (ADR 0022).
	 */
	async expireOne(id: string): Promise<boolean> {
		const record = await this.applyTransition({
			id,
			toStatus: 'EXPIRED',
			actor: 'SYSTEM',
			requireExpired: true,
			now: new Date(),
		})

		return record !== null
	}

	/**
	 * Read one request. A stale Reserved row is expired first, best-effort, so
	 * the returned status always reflects the deadline; transient failures are
	 * swallowed (the sweep will catch the row), real errors are not.
	 */
	async get(customerId: string, id: string): Promise<RequestView> {
		const record = await this.owned(customerId, id)

		if (!isStale(record)) {
			return toView(record)
		}

		await this.lazyExpire(id)

		return toView(await this.owned(customerId, id))
	}

	/** The customer's request history, scoped and paginated; reads never mutate. */
	async list(
		customerId: string,
		filters: RequestFilters,
		pagination: RequestListPagination,
	): Promise<RequestListResult> {
		const result = await this.requests.list(this.prisma, { customerId, filters, pagination })

		return { ...result, items: result.items.map(toView) }
	}

	/** The ordered event log of an owned request — the explainable timeline. */
	async events(customerId: string, id: string): Promise<RequestEventView[]> {
		await this.owned(customerId, id)

		return this.requests.events(this.prisma, id)
	}

	private async submitOnce(customerId: string, input: SubmitInput): Promise<SubmitResult> {
		const ttlSeconds = effectiveTtlSeconds(
			input.reservationTtlSeconds,
			this.reservations.defaultTtlSeconds,
		)
		const hash = payloadHash(input.productSku, input.regionCode, input.quantity, ttlSeconds)

		const existing = await this.requests.findByIdempotencyKey(
			this.prisma,
			customerId,
			input.idempotencyKey,
		)

		if (existing !== null) {
			return replay(existing, hash)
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

			return { request: toView(record), replayed: false }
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

	/**
	 * Gates 3–6 in one transaction, in the global lock order: the contract row
	 * first, then the capacity rows in canonical order. Any throw rolls back
	 * every increment; the capacity CHECK aborts the transaction on exhaustion.
	 */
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
	}

	/**
	 * A failed submit transaction has already aborted, so a gate outcome is
	 * persisted in a fresh transaction; a lost idempotency race replays the
	 * winner; anything else is a real error.
	 */
	private async recover(context: SubmitContext, error: unknown): Promise<SubmitResult> {
		const reason = rejectionReason(error)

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

			return { request: toView(record), replayed: false }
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
		if (!isIdempotencyKeyViolation(error)) {
			return null
		}

		const winner = await this.requests.findByIdempotencyKey(
			this.prisma,
			context.customerId,
			context.input.idempotencyKey,
		)

		return winner === null ? null : replay(winner, context.hash)
	}

	/**
	 * One transition transaction, in the global lock order: the Request guard
	 * (its update takes the row lock) and its event first, then the contract
	 * row, then the capacity rows from the stored snapshot. All or none — a
	 * failed shift rolls the status change back with it.
	 */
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
			return toView(record)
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
}
