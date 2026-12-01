import { Prisma } from '@prisma/client'
import { I18nService } from 'nestjs-i18n'
import { ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common'

import { errorEnvelope } from '@/lib/utils/envelope'
import { resolveLocaleFromHeader } from '@/lib/utils/locale'
import { LoggerService } from '@/lib/modules/logger/logger.service'
import { ERROR_CODES, type ErrorCode } from '@/lib/utils/error-codes'

import type { Request, Response } from 'express'

/** Handles known Prisma request errors: P2002 on the `(customerId, idempotency_key)` pair → `IDEMPOTENCY_CONFLICT`. */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaFilter implements ExceptionFilter {
	constructor(
		private readonly logger: LoggerService,
		private readonly i18n: I18nService,
	) {}

	/** True when a P2002 target names both columns of the idempotency unique index. */
	private isIdempotencyTarget(target: unknown): boolean {
		if (Array.isArray(target)) {
			return (target.includes('customerId') && target.includes('idempotencyKey'))
				|| (target.includes('customer_id') && target.includes('idempotency_key'))
		}

		if (typeof target !== 'string') {
			return false
		}

		const name = target.toLowerCase()

		return (name.includes('customerid') || name.includes('customer_id'))
			&& (name.includes('idempotencykey') || name.includes('idempotency_key'))
	}

	catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost): void {
		const ctx = host.switchToHttp()
		const response = ctx.getResponse<Response>()
		const request = ctx.getRequest<Request>()

		if (response.headersSent) {
			return
		}

		const lang = resolveLocaleFromHeader(request.header('Accept-Language'))
		const idempotency = exception.code === 'P2002' && this.isIdempotencyTarget(exception.meta?.target)
		const status = idempotency ? 409 : 500
		const code: ErrorCode = idempotency ? ERROR_CODES.IDEMPOTENCY_CONFLICT : ERROR_CODES.INTERNAL_ERROR
		const message = this.i18n.t(`error.${code}`, { lang })

		const metadata: Record<string, unknown> = {
			code,
			status,
			path: request.path,
			method: request.method,
			prismaCode: exception.code,
		}

		if (status >= 500) {
			metadata.prismaMeta = exception.meta
			metadata.stack = exception.stack

			this.logger.error('HTTP request failed', PrismaFilter.name, metadata)
		}
		else {
			this.logger.warn('HTTP request rejected', PrismaFilter.name, metadata)
		}

		response.status(status).json(errorEnvelope(code, message))
	}
}
