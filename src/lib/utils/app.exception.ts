import { HttpException } from '@nestjs/common'

import { ERROR_STATUS, type ErrorCode } from '@/lib/utils/error-codes'

import type { AppExceptionOptions } from '@/types/app-exception.types'

/**
 * A typed domain/boundary/transport error carrying a machine `code`. The HTTP
 * status defaults to `ERROR_STATUS[code]` and can be overridden. The exception
 * filter maps this to the envelope (`error` = code, `message` localized,
 * `data`/`meta` passed through).
 */
export class AppException extends HttpException {
	readonly code: ErrorCode
	readonly data: unknown
	readonly meta: Record<string, unknown>

	constructor(code: ErrorCode, options: AppExceptionOptions = {}) {
		const status = options.status ?? ERROR_STATUS[code]
		const data = options.data ?? null
		const meta = options.meta ?? {}

		super({ code, data, meta }, status, { cause: options.cause })

		this.code = code
		this.data = data
		this.meta = meta
	}
}
