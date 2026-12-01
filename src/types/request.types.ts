import type { Request } from 'express'

/**
 * The authenticated caller attached to a request by the Phase 3 auth guard.
 * `id` is the internal customer id; `name` is advisory and optional.
 */
export interface RequestCustomer {
	id: string
	name?: string
}

/** * Express `Request` extended with the request-scoped correlation id and the */
export interface AuthenticatedRequest extends Request {
	requestId?: string
	customer?: RequestCustomer
}
