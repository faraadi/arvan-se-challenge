import { map } from 'rxjs'
import { Reflector } from '@nestjs/core'
import {
	CallHandler,
	ExecutionContext,
	Injectable,
	type NestInterceptor,
} from '@nestjs/common'

import { isMetaResult, successEnvelope } from '@/lib/utils/envelope'
import { RAW_RESPONSE_KEY } from '@/lib/decorators/raw-response.decorator'

import type { Observable } from 'rxjs'

/**
 * Global interceptor that wraps every controller return into the success
 * envelope `{ data, meta: {}, ok: true }`. Handlers (or controllers) marked
 * `@RawResponse()` pass their stream through untouched.
 */
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
	constructor(private readonly reflector: Reflector) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		const isRaw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [
			context.getHandler(),
			context.getClass(),
		])

		if (isRaw) {
			return next.handle()
		}

		return next.handle().pipe(
			map((value) => {
				if (isMetaResult(value)) {
					return successEnvelope(value.data, value.meta)
				}

				return successEnvelope(value ?? null)
			}),
		)
	}
}
