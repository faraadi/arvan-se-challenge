import { randomUUID } from 'node:crypto'

import { Injectable, type NestMiddleware } from '@nestjs/common'

import { LoggerService } from '@/lib/modules/logger/logger.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'

import type { NextFunction, Response } from 'express'
import type { AuthenticatedRequest } from '@/types/request.types'

/** Emits one `http` log line per completed request: method, path, status, duration, customerId, requestId. */
@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
	constructor(
		private readonly logger: LoggerService,
		private readonly metrics: MetricsService,
	) {}

	use(request: AuthenticatedRequest, response: Response, next: NextFunction): void {
		const startedAt = process.hrtime.bigint()
		const requestId = this.resolveRequestId(request)

		request.requestId = requestId
		response.setHeader('X-Request-Id', requestId)

		response.once('finish', () => {
			const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6

			this.logger.http('HTTP request completed', RequestLogMiddleware.name, {
				method: request.method,
				path: this.pathWithoutQuery(request),
				status: response.statusCode,
				duration: durationMs,
				customerId: request.customer?.id,
				requestId,
			})

			this.metrics.observeHttpRequest({
				method: request.method,
				route: this.routeTemplate(request),
				status: response.statusCode,
				durationSeconds: durationMs / 1000,
			})
		})

		this.logger.withRequestId(requestId, () => {
			next()
		})
	}

	private resolveRequestId(request: AuthenticatedRequest): string {
		const header = request.header('X-Request-Id')

		return typeof header === 'string' && header.trim() !== '' ? header : randomUUID()
	}

	private pathWithoutQuery(request: AuthenticatedRequest): string {
		const separator = request.originalUrl.indexOf('?')

		return separator === -1
			? request.originalUrl
			: request.originalUrl.slice(0, separator)
	}

	private routeTemplate(request: AuthenticatedRequest): string {
		const route = request.route as { path?: unknown } | undefined
		const path = route?.path

		return typeof path === 'string' && path !== ''
			? `${request.baseUrl}${path}`
			: 'unmatched'
	}
}
