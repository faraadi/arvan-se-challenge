import { I18nService } from 'nestjs-i18n'
import {
	ArgumentsHost,
	Catch,
	HttpException,
	type ExceptionFilter,
} from '@nestjs/common'

import { errorEnvelope } from '@/lib/utils/envelope'
import { AppException } from '@/lib/utils/app.exception'
import { AppLogger } from '@/lib/modules/logger/logger.service'
import { ERROR_CODES, type ErrorCode } from '@/lib/utils/error-codes'

import type { Request, Response } from 'express'

/** Status-code map from docs/design/api.md, keyed by numeric status. */
const STATUS_TO_CODE: Record<number, ErrorCode> = {
	400: ERROR_CODES.INVALID_BODY,
	401: ERROR_CODES.UNAUTHORIZED,
	404: ERROR_CODES.NOT_FOUND,
	409: ERROR_CODES.TERMINAL_STATE_CONFLICT,
	429: ERROR_CODES.RATE_LIMITED,
}

/**
 * Handles `AppException` (own code/status/data/meta) and every other
 * `HttpException` via the status map: unknown 4xx → `INVALID_BODY`, 5xx →
 * `INTERNAL_ERROR` with the original status preserved. Logs one line (warn
 * 4xx, error with stack 5xx) — never headers, tokens, or bodies.
 */
@Catch(AppException, HttpException)
export class HttpFilter implements ExceptionFilter {
	constructor(
		private readonly logger: AppLogger,
		private readonly i18n: I18nService,
	) {}

	catch(exception: AppException | HttpException, host: ArgumentsHost): void {
		const ctx = host.switchToHttp()
		const response = ctx.getResponse<Response>()
		const request = ctx.getRequest<Request>()

		if (response.headersSent) {
			return
		}

		const firstTag = request.header('Accept-Language')?.split(',')[0]?.trim().toLowerCase() ?? ''
		const lang = firstTag.startsWith('fa') ? 'fa' : 'en'
		const status = exception.getStatus()
		const isApp = exception instanceof AppException
		const fallbackCode = status >= 400 && status < 500
			? ERROR_CODES.INVALID_BODY
			: ERROR_CODES.INTERNAL_ERROR
		const code = isApp ? exception.code : STATUS_TO_CODE[status] ?? fallbackCode
		const message = this.i18n.t(`error.${code}`, { lang })

		const metadata: Record<string, unknown> = {
			code,
			status,
			path: request.path,
			method: request.method,
		}

		if (status >= 500) {
			if (exception.stack !== undefined) {
				metadata.stack = exception.stack
			}

			this.logger.error('HTTP request failed', 'HttpFilter', metadata)
		}
		else {
			this.logger.warn('HTTP request rejected', 'HttpFilter', metadata)
		}

		response.status(status).json(errorEnvelope(
			code,
			message,
			isApp ? exception.data : null,
			isApp ? exception.meta : {},
		))
	}
}
