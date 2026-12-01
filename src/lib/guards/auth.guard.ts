import { createHash } from 'node:crypto'

import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'

import type { AuthenticatedRequest } from '@/types/request.types'

/**
 * The authentication seam between the shared library and the application.
 * `lib/` must never import from `app/`, so the guard depends only on this
 * interface + token; plan 004's contracts module provides the implementation
 * (`{ provide: CUSTOMER_RESOLVER, useExisting: ContractsService }`).
 *
 * Handoff note for plan 004: `ContractsService` may keep its own
 * `authenticate(rawKey)` for other consumers, but it must also implement
 * `resolveByApiKeyHash(apiKeyHash)`. `AuthGuard` hashes exactly once and passes
 * the 64-character SHA-256 hex digest here — never the raw key.
 */
export interface CustomerIdentity {
	id: string
	name?: string
}

export interface CustomerResolver {
	resolveByApiKeyHash(apiKeyHash: string): Promise<CustomerIdentity | null>
}

export const CUSTOMER_RESOLVER = Symbol('CUSTOMER_RESOLVER')

/**
 * Extracts the raw Bearer token from an `Authorization` header value,
 * case-insensitively. Returns `null` when the header is missing, malformed, or
 * empty. Pure so the guard and the tests can exercise every branch.
 */
export function extractBearerToken(header: string | undefined): string | null {
	const trimmed = header?.trim()

	if (trimmed === undefined || trimmed === '') {
		return null
	}

	const scheme = 'bearer '

	if (!trimmed.toLowerCase().startsWith(scheme)) {
		return null
	}

	// The `startsWith(scheme)` guard plus the outer `.trim()` guarantee the
	// remainder is non-empty, so no further emptiness check is needed.
	return trimmed.slice(scheme.length).trim()
}

/**
 * Resolves the caller from a `Bearer` token: the raw token is SHA-256-hashed
 * and the hash is looked up via the injected `CUSTOMER_RESOLVER` seam. The raw
 * token is never stored, logged, or passed to the resolver. Missing, malformed,
 * and unknown credentials all reject with `UNAUTHORIZED` and record the guard
 * rejection metric.
 */
@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		@Inject(CUSTOMER_RESOLVER) private readonly resolver: CustomerResolver,
		private readonly metrics: MetricsService,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
		const bearerToken = extractBearerToken(request.header('Authorization'))

		if (bearerToken === null) {
			this.metrics.recordGuardRejection('UNAUTHORIZED')
			throw new AppException('UNAUTHORIZED')
		}

		const apiKeyHash = createHash('sha256').update(bearerToken).digest('hex')
		const customer = await this.resolver.resolveByApiKeyHash(apiKeyHash)

		if (customer === null) {
			this.metrics.recordGuardRejection('UNAUTHORIZED')
			throw new AppException('UNAUTHORIZED')
		}

		request.customer = customer

		return true
	}
}
