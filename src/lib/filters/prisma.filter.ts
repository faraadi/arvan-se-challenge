import { Prisma } from '@prisma/client'
import { I18nService } from 'nestjs-i18n'
import { ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common'

import { errorEnvelope } from '@/lib/utils/envelope'
import { AppLogger } from '@/lib/modules/logger/logger.service'
import { ERROR_CODES, type ErrorCode } from '@/lib/utils/error-codes'

import type { Request, Response } from 'express'

/**
 * Handles known Prisma request errors: P2002 on the `(customerId,
 * idempotencyKey)` unique index → 409 `IDEMPOTENCY_CONFLICT`; every other
 * Prisma error → 500 `INTERNAL_ERROR` with the generic localized message.
 * Prisma code/meta/stack stay in the log, never on the wire.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaFilter implements ExceptionFilter {
	constructor(
		private readonly logger: AppLogger,
		private readonly i18n: I18nService,
	) {}

	/**
	 * True when a P2002 target names both columns of the idempotency unique
	 * index. Prisma reports the target either as a field array (camelCase
	 * model fields or snake_case column names) or as the constraint name — the
	 * real index is `requests_customer_id_idempotency_key_key` (init
	 * migration), so both naming forms must match.
	 */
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

		const firstTag = request.header('Accept-Language')?.split(',')[0]?.trim().toLowerCase() ?? ''
		const lang = firstTag.startsWith('fa') ? 'fa' : 'en'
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

			this.logger.error('HTTP request failed', 'PrismaFilter', metadata)
		}
		else {
			this.logger.warn('HTTP request rejected', 'PrismaFilter', metadata)
		}

		response.status(status).json(errorEnvelope(code, message))
	}
}
