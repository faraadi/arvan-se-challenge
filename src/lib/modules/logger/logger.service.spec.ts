import { Writable } from 'node:stream'

import { Test } from '@nestjs/testing'
import { describe, expect, it } from 'vitest'
import { ConfigModule, ConfigService } from '@nestjs/config'

import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { LoggerService } from '@/lib/modules/logger/logger.service'

interface Line {
	context?: string
	level?: string
	message?: string
	metadata?: Record<string, unknown>
	requestId?: string
	timestamp?: string
}

function createMemoryDestination(): { chunks: string[], stream: Writable } {
	const chunks: string[] = []
	const stream = new Writable({
		write(
			chunk: Buffer | string,
			_encoding: BufferEncoding,
			callback: (error?: Error | null) => void,
		): void {
			chunks.push(chunk.toString())
			callback()
		},
	})

	return { chunks, stream }
}

function createLogger(): { chunks: string[], logger: LoggerService } {
	const { chunks, stream } = createMemoryDestination()
	// eslint-disable-next-line no-restricted-syntax -- unit fixture: a real LoggerService over a memory stream; no DI graph involved
	const logger = new LoggerService({
		level: 'info',
		dir: 'logs',
		retentionDays: 14,
		destination: stream,
	})

	return { chunks, logger }
}

describe('LoggerService', () => {
	it('emits one http line with the pinned shape', () => {
		const { chunks, logger } = createLogger()

		logger.withRequestId('rid-1', () => {
			logger.http('HTTP request completed', 'RequestLogMiddleware', {
				method: 'GET',
				path: '/healthz',
			})
		})

		expect(chunks).toHaveLength(1)
		const line = JSON.parse(chunks[0]!) as Line

		expect(line.level).toBe('http')
		expect(line.timestamp).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
		)
		expect(line.context).toBe('RequestLogMiddleware')
		expect(line.message).toBe('HTTP request completed')
		expect(line.metadata).toEqual({ method: 'GET', path: '/healthz' })
		expect(line.requestId).toBe('rid-1')
	})

	it('emits exactly the pinned keys and no pid/hostname/time/token', () => {
		const { chunks, logger } = createLogger()

		logger.withRequestId('rid-1', () => {
			logger.http('hello', 'Ctx', { safe: true })
		})

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>
		expect(Object.keys(line).sort((a, b) => a.localeCompare(b))).toEqual([
			'context',
			'level',
			'message',
			'metadata',
			'requestId',
			'timestamp',
		])
		expect(line).not.toHaveProperty('authorization')
		expect(line).not.toHaveProperty('token')
		expect(line).not.toHaveProperty('pid')
		expect(line).not.toHaveProperty('hostname')
	})

	it('tracks the request id only inside withRequestId', () => {
		const { logger } = createLogger()

		expect(logger.currentRequestId()).toBeUndefined()

		const inside = logger.withRequestId('rid-2', () => logger.currentRequestId())

		expect(inside).toBe('rid-2')
		expect(logger.currentRequestId()).toBeUndefined()
	})

	it('emits info/warn/error/fatal with their level labels', () => {
		const { chunks, logger } = createLogger()

		logger.info('info msg', 'Ctx')
		logger.warn('warn msg', 'Ctx')
		logger.error('error msg', 'Ctx')
		logger.fatal('fatal msg', 'Ctx')

		expect(chunks).toHaveLength(4)
		expect(chunks.map(chunk => (JSON.parse(chunk) as Line).level)).toEqual([
			'info',
			'warn',
			'error',
			'fatal',
		])
	})

	it('defaults metadata to an empty object and omits requestId outside a request', () => {
		const { chunks, logger } = createLogger()

		logger.info('info msg', 'Ctx')
		const line = JSON.parse(chunks[0]!) as Line

		expect(line.metadata).toEqual({})
		expect(line.requestId).toBeUndefined()
	})

	it('delegates log/debug/verbose to info', () => {
		const { chunks, logger } = createLogger()

		logger.log('log msg', 'Ctx')
		logger.debug('debug msg', 'Ctx')
		logger.verbose('verbose msg', 'Ctx')

		expect(chunks).toHaveLength(3)
		expect(chunks.map(chunk => (JSON.parse(chunk) as Line).level)).toEqual([
			'info',
			'info',
			'info',
		])
	})
})

describe('LoggerModule', () => {
	it('provides LoggerService', async () => {
		const moduleRef = await Test.createTestingModule({
			imports: [ConfigModule.forRoot({ isGlobal: true }), LoggerModule],
		})
			.overrideProvider(ConfigService)
			.useValue({
				get: (key: string) => ({
					'logging.dir': 'logs',
					'logging.retentionDays': 1,
				})[key],
				getOrThrow: (key: string) => {
					if (key === 'logging.level') {
						return 'silent'
					}

					throw new Error(`unexpected config key: ${key}`)
				},
			})
			.compile()

		expect(moduleRef.get(LoggerService)).toBeInstanceOf(LoggerService)
		await moduleRef.close()
	})
})
