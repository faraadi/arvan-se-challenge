import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core'
import {
	Global,
	MiddlewareConsumer,
	Module,
	type NestModule,
} from '@nestjs/common'

import { BaseFilter } from '@/lib/filters/base.filter'
import { HttpFilter } from '@/lib/filters/http.filter'
import { PrismaFilter } from '@/lib/filters/prisma.filter'
import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { RequestLogMiddleware } from '@/lib/middlewares/request-log.middleware'
import { ResponseEnvelopeInterceptor } from '@/lib/interceptors/response-envelope.interceptor'

/**
 * Global HTTP concerns: the envelope interceptor, the three exception
 * filters, and the request-log middleware. Wired once in `app.module.ts` —
 * no controller changes are required.
 *
 * Filter order matters: Nest picks the first filter whose `@Catch` matches
 * the thrown value, and `@Catch()` matches everything. Nest 12 reverses the
 * registered global-filter list before matching (RouterExceptionFilters
 * calls `filters.reverse()`), so the catch-all `BaseFilter` is registered
 * FIRST and the specific filters last — the effective matching order is
 * HttpFilter, then PrismaFilter, then BaseFilter. The integration spec in
 * http.filter.spec.ts proves each exception kind lands in the right filter.
 */
@Global()
@Module({
	imports: [LoggerModule, MetricsModule],
	providers: [
		{ provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
		{ provide: APP_FILTER, useClass: BaseFilter },
		{ provide: APP_FILTER, useClass: PrismaFilter },
		{ provide: APP_FILTER, useClass: HttpFilter },
	],
})
export class HttpModule implements NestModule {
	configure(consumer: MiddlewareConsumer): void {
		consumer.apply(RequestLogMiddleware).forRoutes('{*path}')
	}
}
