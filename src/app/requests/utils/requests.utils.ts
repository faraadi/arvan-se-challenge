import { createHash, randomInt } from 'node:crypto'

import { AppException } from '@/lib/utils/app.exception'
import { CONNECTION_LOSS_MESSAGE, CONSTRAINT_VIOLATION_CODE, RETRYABLE_CODES, RETRY_ATTEMPTS, SQL_STATE_IN_MESSAGE } from '@/app/requests/requests.constant'

function stringField(value: unknown, key: string): string | null {
	if (typeof value !== 'object' || value === null) {
		return null
	}

	const field = (value as Record<string, unknown>)[key]

	return typeof field === 'string' ? field : null
}

/** Prisma surfaces a raw SQLSTATE as its own code or under `meta` shapes. */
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

/** The query engine renders the SQLSTATE only inside the error message. */
function sqlStateOf(error: unknown): string | null {
	const code = stringField(error, 'code')

	if (code !== null && /^\d{5}$/.test(code)) {
		return code
	}

	return codeFromMeta(error) ?? SQL_STATE_IN_MESSAGE.exec(messageOf(error))?.[1] ?? null
}

/** The PostgreSQL CHECK/unique SQLSTATE, via any of the Prisma shapes. */
export function isConstraintViolation(error: unknown): boolean {
	return sqlStateOf(error) === CONSTRAINT_VIOLATION_CODE
}

/** The rendered message text of an unknown-shaped thrown value. */
export { messageOf }

/** A string field off an unknown-shaped thrown value (Prisma error shapes). */
export { stringField }

/** Retryable = deadlock, serialization failure, Prisma write conflict, or connection loss. */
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

/** SHA-256 over the effective terms (product, region, quantity, effective TTL). */
export function payloadHash(
	productSku: string,
	regionCode: string,
	quantity: bigint,
	ttlSeconds: number,
): string {
	const terms = JSON.stringify([productSku, regionCode, quantity.toString(), ttlSeconds])

	return createHash('sha256').update(terms).digest('hex')
}
