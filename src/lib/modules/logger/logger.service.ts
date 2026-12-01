import { join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'

import pino from 'pino'

import type { DestinationStream, Logger as PinoLogger } from 'pino'

/**
 * Per-process store holding the current request id. The `mixin` below reads it
 * so every line emitted inside `withRequestId` carries the same `requestId`.
 */
const requestIdStore = new AsyncLocalStorage<string>()

export interface AppLoggerOptions {
	level: string
	dir: string
	retentionDays: number
	destination?: DestinationStream
}

const HTTP_LEVEL_VALUE = 35

const TEST_ENV = process.env.VITEST === 'true'
	|| process.env.NODE_ENV === 'test'

/**
 * Structured JSON logger built on pino. The line shape is pinned by
 * docs/design/observability.md and ADR 0016: `requestId?`, `timestamp` (ISO),
 * `level` (string label), `context`, `message`, `metadata`.
 */
export class AppLogger {
	private readonly logger: PinoLogger<'http'>

	constructor(options: AppLoggerOptions) {
		this.logger = this.build(options)
	}

	private build(options: AppLoggerOptions): PinoLogger<'http'> {
		const common: pino.LoggerOptions<'http'> = {
			level: options.level,
			customLevels: { http: HTTP_LEVEL_VALUE },
			messageKey: 'message',
			base: undefined,
			timestamp: (): string => `,"timestamp":"${new Date().toISOString()}"`,
			formatters: {
				level: label => ({ level: label }),
			},
			mixin: (): { requestId?: string } => {
				const requestId = requestIdStore.getStore()

				return requestId === undefined ? {} : { requestId }
			},
		}

		if (options.destination !== undefined) {
			return pino(common, options.destination)
		}

		if (TEST_ENV) {
			return pino(common)
		}

		return pino(
			common,
			pino.transport({
				target: 'pino-roll',
				options: {
					// pino-roll 4 derives the file extension from the name via
					// `sanitizeFile(file)`; a bare `app-logs` (no dot) falls back
					// to `.log`, ignoring a separate `extension` option. Put the
					// suffix in the name so the acceptance glob `logs/app-*.jsonl`
					// matches — do not switch back to `app-logs` + `extension`.
					file: join(options.dir, 'app-logs.jsonl'),
					frequency: 'daily',
					dateFormat: 'yyyy-MM-dd',
					mkdir: true,
					limit: { count: options.retentionDays },
				},
			}),
		)
	}

	http(
		message: string,
		context: string,
		metadata: Record<string, unknown> = {},
	): void {
		this.logger.http({ context, metadata }, message)
	}

	info(
		message: string,
		context: string,
		metadata: Record<string, unknown> = {},
	): void {
		this.logger.info({ context, metadata }, message)
	}

	warn(
		message: string,
		context: string,
		metadata: Record<string, unknown> = {},
	): void {
		this.logger.warn({ context, metadata }, message)
	}

	error(
		message: string,
		context: string,
		metadata: Record<string, unknown> = {},
	): void {
		this.logger.error({ context, metadata }, message)
	}

	fatal(
		message: string,
		context: string,
		metadata: Record<string, unknown> = {},
	): void {
		this.logger.fatal({ context, metadata }, message)
	}

	/** Nest `LoggerService` compatibility shims — delegate to `info`. */
	log(
		message: string,
		context = '',
		metadata: Record<string, unknown> = {},
	): void {
		this.info(message, context, metadata)
	}

	debug(
		message: string,
		context = '',
		metadata: Record<string, unknown> = {},
	): void {
		this.info(message, context, metadata)
	}

	verbose(
		message: string,
		context = '',
		metadata: Record<string, unknown> = {},
	): void {
		this.info(message, context, metadata)
	}

	withRequestId<T>(requestId: string, fn: () => T): T {
		return requestIdStore.run(requestId, fn)
	}

	currentRequestId(): string | undefined {
		return requestIdStore.getStore()
	}
}
