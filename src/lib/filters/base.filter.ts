import { I18nService } from 'nestjs-i18n'
import { ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common'

import { errorEnvelope } from '@/lib/utils/envelope'
import { ERROR_CODES } from '@/lib/utils/error-codes'
import { resolveLocaleFromHeader } from '@/lib/utils/locale'
import { LoggerService } from '@/lib/modules/logger/logger.service'

import type { Request, Response } from 'express'

/** Catch-all for anything the specific filters do not handle: 500 with the envelope. */
@Catch()
export class BaseFilter implements ExceptionFilter {
	constructor(
		private readonly logger: LoggerService,
		private readonly i18n: I18nService,
	) {}

	catch(exception: unknown, host: ArgumentsHost): void {
		const ctx = host.switchToHttp()
		const response = ctx.getResponse<Response>()
		const request = ctx.getRequest<Request>()

		if (response.headersSent) {
			return
		}

		const lang = resolveLocaleFromHeader(request.header('Accept-Language'))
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

		this.logger.error('HTTP request failed', BaseFilter.name, metadata)

		response.status(500).json(errorEnvelope(code, message))
	}
}
