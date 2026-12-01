import type { Request } from 'express'

/**
 * The authenticated caller attached to a request by the Phase 3 auth guard.
 * `id` is the internal customer id; `name` is advisory and optional.
 */
export interface RequestCustomer {
	id: string
	name?: string
}

/** Express `Request` extended with the correlation id and the resolved customer. */
export interface AuthenticatedRequest extends Request {
	requestId?: string
	customer?: RequestCustomer
}
