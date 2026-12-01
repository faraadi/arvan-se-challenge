import { createHash } from 'node:crypto'

import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { extractBearerToken } from '@/lib/guards/auth.utils'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'

import type { AuthenticatedRequest } from '@/types/request.types'
import type { CustomerResolver } from '@/lib/guards/types/auth.types'

export const CUSTOMER_RESOLVER = Symbol('CUSTOMER_RESOLVER')

/** Resolves the caller from a `Bearer` token — hashed once, never stored raw. */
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
