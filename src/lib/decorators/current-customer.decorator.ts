import { createParamDecorator, type ExecutionContext } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'

import type { CustomerIdentity } from '@/lib/guards/auth.guard'
import type { AuthenticatedRequest } from '@/types/request.types'

/**
 * Parameter decorator resolving the authenticated customer attached by
 * `AuthGuard`. Throws `UNAUTHORIZED` when the request is not authenticated
 * (for example, on a route that was accidentally left without the guard).
 */
export const CurrentCustomer = createParamDecorator(
	(_data: unknown, context: ExecutionContext): CustomerIdentity => {
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
		const customer = request.customer

		if (customer === undefined) {
			throw new AppException('UNAUTHORIZED')
		}

		return customer
	},
)
