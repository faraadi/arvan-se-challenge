/**
 * Shared, domain-free types. Domain types live with the module that owns them.
 */
export interface HealthResponse {
	ok: boolean
}

export const HEALTH_OK = true
