/**
 * Canonical machine error codes for the API envelope (`error` field) and the
 * i18n catalogs. The set and their HTTP mapping follow docs/design/api.md
 * ("Response envelope" + "Status-code map") and ADR 0015.
 *
 * Boundary codes are rejected before any domain work (HTTP 400). Domain reason
 * codes are normally persisted as Rejected request outcomes and, when thrown,
 * map to HTTP 409. Transport codes cover identity, routing, and rate limiting.
 */
export const ERROR_CODES = {
	// Domain reason codes — normally persisted on a Rejected request.
	PRODUCT_INACTIVE: 'PRODUCT_INACTIVE',
	NOT_OFFERED_IN_REGION: 'NOT_OFFERED_IN_REGION',
	CAPACITY_POOL_MISSING: 'CAPACITY_POOL_MISSING',
	QUANTITY_NOT_MULTIPLE: 'QUANTITY_NOT_MULTIPLE',
	EXCEEDS_MAX_PER_REQUEST: 'EXCEEDS_MAX_PER_REQUEST',
	NO_QUOTA_ROW: 'NO_QUOTA_ROW',
	ACTIVE_REQUEST_CAP_REACHED: 'ACTIVE_REQUEST_CAP_REACHED',
	QUOTA_CEILING_EXCEEDED: 'QUOTA_CEILING_EXCEEDED',
	INSUFFICIENT_CAPACITY: 'INSUFFICIENT_CAPACITY',

	// Boundary codes — rejected before domain logic runs.
	INVALID_BODY: 'INVALID_BODY',
	UNKNOWN_PRODUCT: 'UNKNOWN_PRODUCT',
	UNKNOWN_REGION: 'UNKNOWN_REGION',
	MISSING_IDEMPOTENCY_KEY: 'MISSING_IDEMPOTENCY_KEY',
	QUANTITY_BELOW_MINIMUM: 'QUANTITY_BELOW_MINIMUM',
	INVALID_QUERY: 'INVALID_QUERY',

	// Transport codes — identity, routing, and rate limiting.
	IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
	TERMINAL_STATE_CONFLICT: 'TERMINAL_STATE_CONFLICT',
	NOT_FOUND: 'NOT_FOUND',
	UNAUTHORIZED: 'UNAUTHORIZED',
	RATE_LIMITED: 'RATE_LIMITED',

	// 5xx — transient infrastructure failure; retry-safe.
	INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES]

/**
 * HTTP status for each code, per docs/design/api.md "Status-code map".
 * 400 = boundary; 409 = domain reasons + idempotency/terminal conflicts;
 * 401/404/429 = identity/routing/rate; 500 = internal.
 */
export const ERROR_STATUS: Record<ErrorCode, number> = {
	PRODUCT_INACTIVE: 409,
	NOT_OFFERED_IN_REGION: 409,
	CAPACITY_POOL_MISSING: 409,
	QUANTITY_NOT_MULTIPLE: 409,
	EXCEEDS_MAX_PER_REQUEST: 409,
	NO_QUOTA_ROW: 409,
	ACTIVE_REQUEST_CAP_REACHED: 409,
	QUOTA_CEILING_EXCEEDED: 409,
	INSUFFICIENT_CAPACITY: 409,

	INVALID_BODY: 400,
	UNKNOWN_PRODUCT: 400,
	UNKNOWN_REGION: 400,
	MISSING_IDEMPOTENCY_KEY: 400,
	QUANTITY_BELOW_MINIMUM: 400,
	INVALID_QUERY: 400,

	IDEMPOTENCY_CONFLICT: 409,
	TERMINAL_STATE_CONFLICT: 409,
	NOT_FOUND: 404,
	UNAUTHORIZED: 401,
	RATE_LIMITED: 429,

	INTERNAL_ERROR: 500,
}
