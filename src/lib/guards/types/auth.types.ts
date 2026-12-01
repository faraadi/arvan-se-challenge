/** The authenticated caller resolved from the Bearer token. */
export interface CustomerIdentity {
	id: string
	name?: string
}

/** * The authentication seam between the shared library and the application: */
export interface CustomerResolver {
	resolveByApiKeyHash(apiKeyHash: string): Promise<CustomerIdentity | null>
}
