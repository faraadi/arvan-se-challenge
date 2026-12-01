import type { Request } from 'express'

/**
 * The authenticated caller attached to a request by the Phase 3 auth guard.
 * `id` is the internal customer id; `name` is advisory and optional.
 */
export interface RequestCustomer {
	id: string
	name?: string
}

/**
 * Express `Request` extended with the request-scoped correlation id and the
 * resolved customer. `requestId` is set by the request-log middleware;
 * `customer` by the auth guard (undefined before Phase 3 wiring).
 */
export interface AuthenticatedRequest extends Request {
	requestId?: string
	customer?: RequestCustomer
}
