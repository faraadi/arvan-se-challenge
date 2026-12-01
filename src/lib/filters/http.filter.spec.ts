import { join } from 'node:path'
import { Writable } from 'node:stream'

import request from 'supertest'
import { Test } from '@nestjs/testing'
import { Prisma } from '@prisma/client'
import { ThrottlerException } from '@nestjs/throttler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AcceptLanguageResolver, I18nJsonLoader, I18nModule } from 'nestjs-i18n'
import {
	BadRequestException,
	ConflictException,
	Controller,
	Get,
	HttpException,
	NotFoundException,
	UnauthorizedException,
	type ArgumentsHost,
	type INestApplication,
} from '@nestjs/common'

import en from '@/i18n/locales/en/error.json'
import fa from '@/i18n/locales/fa/error.json'
import { HttpFilter } from '@/lib/filters/http.filter'
import { AppException } from '@/lib/utils/app.exception'
import { HttpModule } from '@/lib/modules/http/http.module'
import { LoggerService } from '@/lib/modules/logger/logger.service'

import type { Server } from 'node:http'
import type { I18nOptions } from 'nestjs-i18n'

function i18nOptions(): I18nOptions {
	return {
		fallbackLanguage: 'en',
		loader: I18nJsonLoader,
		loaderOptions: {
			path: join(process.cwd(), 'src/i18n/locales'),
			watch: false,
		},
		resolvers: [new AcceptLanguageResolver()],
	}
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

function createLogger(chunks: string[], stream: Writable): LoggerService {
	// eslint-disable-next-line no-restricted-syntax -- unit fixture: a real LoggerService over a memory stream; no DI graph involved
	return new LoggerService({
		level: 'info',
		dir: 'logs',
		retentionDays: 14,
		destination: stream,
	})
}

async function createFilter(): Promise<{ filter: HttpFilter, chunks: string[] }> {
	const { chunks, stream } = createMemoryDestination()
	const moduleRef = await Test.createTestingModule({
		imports: [I18nModule.forRoot(i18nOptions())],
		providers: [
			{ provide: LoggerService, useValue: createLogger(chunks, stream) },
			HttpFilter,
		],
	}).compile()

	return { filter: moduleRef.get(HttpFilter), chunks }
}

function createMockHost(acceptLanguage?: string): {
	host: ArgumentsHost
	status: ReturnType<typeof vi.fn>
	json: ReturnType<typeof vi.fn>
} {
	const json = vi.fn()
	const status = vi.fn(() => ({ json }))
	const request = {
		header(name: string): string | undefined {
			return name.toLowerCase() === 'accept-language' ? acceptLanguage : undefined
		},
		path: '/boom',
		method: 'GET',
	}
	const response = { headersSent: false, status }
	const host = {
		switchToHttp: () => ({
			getResponse: () => response,
			getRequest: () => request,
		}),
	} as unknown as ArgumentsHost

	return { host, status, json }
}

async function catchException(
	exception: AppException | HttpException,
	acceptLanguage?: string,
): Promise<{ status: ReturnType<typeof vi.fn>, json: ReturnType<typeof vi.fn> }> {
	const { filter } = await createFilter()
	const mock = createMockHost(acceptLanguage)

	filter.catch(exception, mock.host)

	return mock
}

describe('HttpFilter mapping', () => {
	it('maps an AppException to its own code, status, and localized message', async () => {
		const mock = await catchException(new AppException('INSUFFICIENT_CAPACITY'))

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.INSUFFICIENT_CAPACITY,
			error: 'INSUFFICIENT_CAPACITY',
		})
	})

	it('preserves AppException data and meta', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost()

		filter.catch(
			new AppException('TERMINAL_STATE_CONFLICT', {
				data: { status: 'cancelled' },
				meta: { hint: 'already-terminal' },
			}),
			mock.host,
		)

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith({
			data: { status: 'cancelled' },
			meta: { hint: 'already-terminal' },
			ok: false,
			message: en.TERMINAL_STATE_CONFLICT,
			error: 'TERMINAL_STATE_CONFLICT',
		})
	})

	it('maps BadRequestException to 400 INVALID_BODY', async () => {
		const mock = await catchException(new BadRequestException())

		expect(mock.status).toHaveBeenCalledWith(400)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'INVALID_BODY', message: en.INVALID_BODY }),
		)
	})

	it('maps UnauthorizedException to 401 UNAUTHORIZED', async () => {
		const mock = await catchException(new UnauthorizedException())

		expect(mock.status).toHaveBeenCalledWith(401)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'UNAUTHORIZED', message: en.UNAUTHORIZED }),
		)
	})

	it('maps NotFoundException to 404 NOT_FOUND', async () => {
		const mock = await catchException(new NotFoundException())

		expect(mock.status).toHaveBeenCalledWith(404)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'NOT_FOUND', message: en.NOT_FOUND }),
		)
	})

	it('maps ConflictException to 409 TERMINAL_STATE_CONFLICT', async () => {
		const mock = await catchException(new ConflictException())

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'TERMINAL_STATE_CONFLICT', message: en.TERMINAL_STATE_CONFLICT }),
		)
	})

	it('maps ThrottlerException to 429 RATE_LIMITED', async () => {
		const mock = await catchException(new ThrottlerException())

		expect(mock.status).toHaveBeenCalledWith(429)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'RATE_LIMITED', message: en.RATE_LIMITED }),
		)
	})

	it('maps a 503 HttpException to 503 INTERNAL_ERROR, preserving the status', async () => {
		const mock = await catchException(new HttpException('Database is not reachable', 503))

		expect(mock.status).toHaveBeenCalledWith(503)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'INTERNAL_ERROR', message: en.INTERNAL_ERROR }),
		)
	})

	it('maps an unknown 4xx status to INVALID_BODY', async () => {
		const mock = await catchException(new HttpException('nope', 422))

		expect(mock.status).toHaveBeenCalledWith(422)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'INVALID_BODY' }),
		)
	})

	it('selects the Persian catalog message for fa and fa-*', async () => {
		const faMock = await catchException(new AppException('INSUFFICIENT_CAPACITY'), 'fa')
		const faIrMock = await catchException(new AppException('INSUFFICIENT_CAPACITY'), 'fa-IR')

		expect(faMock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: fa.INSUFFICIENT_CAPACITY }),
		)
		expect(faIrMock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: fa.INSUFFICIENT_CAPACITY }),
		)
	})

	it('uses the first Accept-Language tag, falling back to English', async () => {
		const enFirstMock = await catchException(new AppException('INSUFFICIENT_CAPACITY'), 'en-US,en;q=0.9,fa;q=0.8')
		const deMock = await catchException(new AppException('INSUFFICIENT_CAPACITY'), 'de')

		expect(enFirstMock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: en.INSUFFICIENT_CAPACITY }),
		)
		expect(deMock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: en.INSUFFICIENT_CAPACITY }),
		)
	})

	it('logs one warn line for 4xx with code/status/path/method, never headers', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(new AppException('INSUFFICIENT_CAPACITY'), mock.host)

		expect(chunks).toHaveLength(1)
		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('warn')
		expect(line.context).toBe('HttpFilter')
		expect(line.metadata).toMatchObject({
			code: 'INSUFFICIENT_CAPACITY',
			status: 409,
			method: 'GET',
			path: '/boom',
		})
		expect(line.metadata).not.toHaveProperty('authorization')
		expect(line.metadata).not.toHaveProperty('body')
	})

	it('logs one error line with a stack for 5xx', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(new HttpException('Database is not reachable', 503), mock.host)

		expect(chunks).toHaveLength(1)
		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('error')
		expect(line.context).toBe('HttpFilter')
		expect(typeof (line.metadata as Record<string, unknown>).stack).toBe('string')
	})

	it('does nothing when headers are already sent', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()
		const response = mock.host.switchToHttp().getResponse<{ headersSent: boolean }>()
		response.headersSent = true

		filter.catch(new BadRequestException(), mock.host)

		expect(mock.status).not.toHaveBeenCalled()
		expect(chunks).toHaveLength(0)
	})
})

@Controller('probe')
class ProbeController {
	@Get('app')
	app(): never {
		throw new AppException('INSUFFICIENT_CAPACITY')
	}

	@Get('error')
	error(): never {
		throw new Error('secret detail')
	}

	@Get('idempotency')
	idempotency(): never {
		throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
			code: 'P2002',
			clientVersion: '6.19.3',
			meta: { target: ['customerId', 'idempotencyKey'] },
		})
	}

	@Get('prisma')
	prisma(): never {
		throw new Prisma.PrismaClientKnownRequestError('Record not found', {
			code: 'P2025',
			clientVersion: '6.19.3',
		})
	}
}

describe('HttpModule filter specificity (integration)', () => {
	let app: INestApplication
	let chunks: string[]

	function lastLine(context: string): Record<string, unknown> {
		const lines = chunks
			.map(chunk => JSON.parse(chunk) as Record<string, unknown>)
			.filter(line => line.context === context)

		expect(lines.length).toBeGreaterThan(0)

		return lines.at(-1)!
	}

	beforeAll(async () => {
		const destination = createMemoryDestination()
		chunks = destination.chunks

		const moduleRef = await Test.createTestingModule({
			imports: [HttpModule, I18nModule.forRoot(i18nOptions())],
			controllers: [ProbeController],
		})
			.overrideProvider(LoggerService)
			.useValue(createLogger(destination.chunks, destination.stream))
			.compile()

		app = moduleRef.createNestApplication()
		await app.init()
	})

	afterAll(async () => {
		await app.close()
	})

	it('routes an AppException to HttpFilter with its own code', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/app')
			.set('Authorization', 'Bearer super-secret-token')
			.expect(409)

		expect(response.body).toEqual({
			data: null,
			meta: {},
			ok: false,
			message: en.INSUFFICIENT_CAPACITY,
			error: 'INSUFFICIENT_CAPACITY',
		})

		const line = lastLine('HttpFilter')

		expect(line.level).toBe('warn')
		expect(chunks.join('')).not.toContain('super-secret-token')
	})

	it('localizes the AppException message in Persian', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/app')
			.set('Accept-Language', 'fa')
			.expect(409)

		expect(response.body).toHaveProperty('message', fa.INSUFFICIENT_CAPACITY)
	})

	it('routes a plain Error to BaseFilter without leaking the message', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/error')
			.expect(500)

		expect(response.body).toEqual({
			data: null,
			meta: {},
			ok: false,
			message: en.INTERNAL_ERROR,
			error: 'INTERNAL_ERROR',
		})
		expect(JSON.stringify(response.body)).not.toContain('secret detail')

		const line = lastLine('BaseFilter')

		expect(line.level).toBe('error')
		expect(typeof (line.metadata as Record<string, unknown>).stack).toBe('string')
	})

	it('routes a P2002 idempotency conflict to PrismaFilter as 409', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/idempotency')
			.expect(409)

		expect(response.body).toEqual({
			data: null,
			meta: {},
			ok: false,
			message: en.IDEMPOTENCY_CONFLICT,
			error: 'IDEMPOTENCY_CONFLICT',
		})

		const line = lastLine('PrismaFilter')

		expect(line.level).toBe('warn')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2002' })
	})

	it('routes other Prisma errors to PrismaFilter as 500 with details only in the log', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/prisma')
			.expect(500)

		expect(response.body).toEqual({
			data: null,
			meta: {},
			ok: false,
			message: en.INTERNAL_ERROR,
			error: 'INTERNAL_ERROR',
		})
		expect(JSON.stringify(response.body)).not.toContain('P2025')

		const line = lastLine('PrismaFilter')

		expect(line.level).toBe('error')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2025' })
	})
})
