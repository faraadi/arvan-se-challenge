import { I18nService } from 'nestjs-i18n'
import { ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common'

import { errorEnvelope } from '@/lib/utils/envelope'
import { ERROR_CODES } from '@/lib/utils/error-codes'
import { AppLogger } from '@/lib/modules/logger/logger.service'

import type { Request, Response } from 'express'

/**
 * Catch-all for anything the specific filters do not handle: 500
 * `INTERNAL_ERROR` with the generic localized message — no exception text
 * reaches the client. The stack (when present) is logged, never headers,
 * tokens, or bodies.
 */
@Catch()
export class BaseFilter implements ExceptionFilter {
	constructor(
		private readonly logger: AppLogger,
		private readonly i18n: I18nService,
	) {}

	catch(exception: unknown, host: ArgumentsHost): void {
		const ctx = host.switchToHttp()
		const response = ctx.getResponse<Response>()
		const request = ctx.getRequest<Request>()

		if (response.headersSent) {
			return
		}

		const firstTag = request.header('Accept-Language')?.split(',')[0]?.trim().toLowerCase() ?? ''
		const lang = firstTag.startsWith('fa') ? 'fa' : 'en'
		const code = ERROR_CODES.INTERNAL_ERROR
		const message = this.i18n.t(`error.${code}`, { lang })

		const metadata: Record<string, unknown> = {
			code,
			status: 500,
			path: request.path,
			method: request.method,
		}

		if (exception instanceof Error && exception.stack !== undefined) {
			metadata.stack = exception.stack
		}

		this.logger.error('HTTP request failed', 'BaseFilter', metadata)

		response.status(500).json(errorEnvelope(code, message))
	}
}
