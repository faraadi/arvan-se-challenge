import type { ErrorCode } from '@/lib/utils/error-codes'

/** Interactive-transaction budget: lock waits plus the bundle writes fit comfortably. */
export const TX_OPTIONS = { maxWait: 20_000, timeout: 30_000 }

/** In-request retry budget for transient database failures (ADR 0013). */
export const RETRY_ATTEMPTS = 3

/**
 * Transient failures only: PostgreSQL deadlock/serialization (`40P01`/`40001`),
 * Prisma's write conflict (`P2034`), transaction timeout (`P2028`), connection
 * loss (`P100x`/`P1017`), and pool-acquire timeout (`P2024`). Constraint CHECKs
 * and `AppException`s are deterministic and never enter this set.
 */
export const RETRYABLE_CODES = new Set([
	'40001',
	'40P01',
	'P1001',
	'P1002',
	'P1008',
	'P1017',
	'P2024',
	'P2028',
	'P2034',
])

export const CONSTRAINT_VIOLATION_CODE = '23514'

export const UNIQUE_VIOLATION_CODE = 'P2002'

/** The `(customer_id, idempotency_key)` unique index, as Prisma names it in `meta.target`. */
export const IDEMPOTENCY_KEY_FIELDS = ['customer_id', 'idempotency_key']

/** Capacity exhaustion is the capacity CHECK only (ADR 0014) — never a blanket `23514`. */
export const CAPACITY_CONSTRAINT_PATTERN = /capacity_within_total_check|relation \\?"capacity\\?"/

export const SQL_STATE_IN_MESSAGE = /\bcode: "([0-9A-Z]{5})"/

export const CONNECTION_LOSS_MESSAGE
	= /connection (?:closed|reset|lost|refused|terminated)|(?:closed|reset|lost|terminated) the connection|ECONNRESET|ECONNREFUSED|ETIMEDOUT/i

/** Domain gate failures that persist a Rejected outcome instead of throwing. */
export const REJECTION_CODES = new Set<ErrorCode>([
	'NO_QUOTA_ROW',
	'QUOTA_CEILING_EXCEEDED',
	'ACTIVE_REQUEST_CAP_REACHED',
	'CAPACITY_POOL_MISSING',
])

// OpenAPI example rows — API-doc substance, kept in one home (AGENTS.md §8).
/** `limit` default and ceiling per docs/design/api.md — shared by both modes. */
export const DEFAULT_LIMIT = 50

/** Realistic example rows for the OpenAPI annotations, in the seeded shapes. */
export const RESERVED_EXAMPLE = {
	id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	status: 'RESERVED',
	productSku: 'vm-s',
	regionCode: 'tehran',
	quantity: 2,
	expiry: '2026-12-01T09:45:00.000Z',
	reasonCode: null,
	createdAt: '2026-12-01T09:30:00.000Z',
	updatedAt: '2026-12-01T09:30:00.000Z',
}

export const REJECTED_EXAMPLE = {
	id: '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a',
	status: 'REJECTED',
	productSku: 'vm-m',
	regionCode: 'tehran',
	quantity: 1,
	expiry: null,
	reasonCode: 'NO_QUOTA_ROW',
	createdAt: '2026-12-01T09:31:00.000Z',
	updatedAt: '2026-12-01T09:31:00.000Z',
}

export const CONFIRMED_EXAMPLE = {
	...RESERVED_EXAMPLE,
	status: 'CONFIRMED',
	expiry: null,
	updatedAt: '2026-12-01T09:40:00.000Z',
}

export const CANCELLED_EXAMPLE = {
	...RESERVED_EXAMPLE,
	status: 'CANCELLED',
	expiry: null,
	updatedAt: '2026-12-01T09:38:00.000Z',
}

/** Cursor-mode page anchor for a page ending at the rejected example row. */
export const NEXT_CURSOR_EXAMPLE
	= 'MjAyNi0xMi0wMVQwOTozMTowMC4wMDBaLDFkMmUzZjRhLTViNmMtNGQ3ZS04ZjlhLTBiMWMyZDNlNGY1YQ'

/** The stand-in Authorization header, shared by the three POST annotations. */
export const AUTH_HEADER = {
	name: 'Authorization',
	required: true,
	description:
		'Stand-in identity: `Bearer <api-key>` — production identity must come '
		+ 'from a trusted authentication context.',
} as const
