import { Injectable, type ExecutionContext } from '@nestjs/common'
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler'

/**
 * Throttler guard adding the API's standard `Retry-After` header on 429:
 * docs/design/api.md and ADR 0016 require the plain header on every 429.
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
