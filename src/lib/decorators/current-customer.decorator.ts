import { createParamDecorator, type ExecutionContext } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'

import type { AuthenticatedRequest } from '@/types/request.types'
import type { CustomerIdentity } from '@/lib/guards/types/auth.types'

/** Parameter decorator resolving the authenticated customer attached by `AuthGuard`. */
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
