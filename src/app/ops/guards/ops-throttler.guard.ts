import { Injectable, type ExecutionContext } from '@nestjs/common'
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler'

/**
 * * Throttler guard that adds the API's standard `Retry-After` header on 429.
 * * `Retry-After` only for `default`, but docs/design/api.md and ADR 0016 require
 */
@Injectable()
export class OpsThrottlerGuard extends ThrottlerGuard {
	protected override async throwThrottlingException(
		context: ExecutionContext,
		detail: ThrottlerLimitDetail,
	): Promise<void> {
		const response = context.switchToHttp().getResponse<{
			setHeader(name: string, value: string): void
		}>()

		response.setHeader('Retry-After', String(Math.max(1, detail.timeToBlockExpire)))

		await super.throwThrottlingException(context, detail)
	}
}
