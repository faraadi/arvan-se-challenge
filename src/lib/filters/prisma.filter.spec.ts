import { join } from 'node:path'
import { Writable } from 'node:stream'

import { Test } from '@nestjs/testing'
import { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { type ArgumentsHost } from '@nestjs/common'
import { AcceptLanguageResolver, I18nJsonLoader, I18nModule } from 'nestjs-i18n'

import en from '@/i18n/locales/en/error.json'
import fa from '@/i18n/locales/fa/error.json'
import { PrismaFilter } from '@/lib/filters/prisma.filter'
import { LoggerService } from '@/lib/modules/logger/logger.service'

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

async function createFilter(): Promise<{ filter: PrismaFilter, chunks: string[] }> {
	const { chunks, stream } = createMemoryDestination()
	// eslint-disable-next-line no-restricted-syntax -- unit fixture: a real LoggerService over a memory stream; no DI graph involved
	const logger = new LoggerService({
		level: 'info',
		dir: 'logs',
		retentionDays: 14,
		destination: stream,
	})

	const moduleRef = await Test.createTestingModule({
		imports: [I18nModule.forRoot(i18nOptions())],
		providers: [{ provide: LoggerService, useValue: logger }, PrismaFilter],
	}).compile()

	return { filter: moduleRef.get(PrismaFilter), chunks }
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
		path: '/v1/requests',
		method: 'POST',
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

function createError(code: string, meta?: Record<string, unknown>): Prisma.PrismaClientKnownRequestError {
	return new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields', {
		code,
		clientVersion: '6.19.3',
		meta,
	})
}

describe('PrismaFilter', () => {
	it('maps P2002 on the (customerId, idempotencyKey) array target to 409 IDEMPOTENCY_CONFLICT', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(createError('P2002', { target: ['customerId', 'idempotencyKey'] }), mock.host)

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.IDEMPOTENCY_CONFLICT,
			error: 'IDEMPOTENCY_CONFLICT',
		})

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('warn')
		expect(line.context).toBe('PrismaFilter')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2002', status: 409 })
	})

	it('maps P2002 naming both columns in a constraint-name string to 409', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost()

		filter.catch(
			createError('P2002', { target: 'requests_customerId_idempotencyKey_key' }),
			mock.host,
		)

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ error: 'IDEMPOTENCY_CONFLICT' }),
		)
	})

	it('maps P2002 on the real snake_case constraint name to 409 IDEMPOTENCY_CONFLICT', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		// The actual unique index from prisma/migrations/20261130203351_init.
		filter.catch(
			createError('P2002', { target: 'requests_customer_id_idempotency_key_key' }),
			mock.host,
		)

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.IDEMPOTENCY_CONFLICT,
			error: 'IDEMPOTENCY_CONFLICT',
		})

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('warn')
		expect(line.context).toBe('PrismaFilter')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2002', status: 409 })
	})

	it('maps P2002 on a snake_case column array to 409 IDEMPOTENCY_CONFLICT', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost()

		filter.catch(createError('P2002', { target: ['customer_id', 'idempotency_key'] }), mock.host)

		expect(mock.status).toHaveBeenCalledWith(409)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ error: 'IDEMPOTENCY_CONFLICT', message: en.IDEMPOTENCY_CONFLICT }),
		)
	})

	it('maps P2002 on another target to 500 INTERNAL_ERROR with details only in the log', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(createError('P2002', { target: ['email'] }), mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.INTERNAL_ERROR,
			error: 'INTERNAL_ERROR',
		})
		expect(JSON.stringify(mock.json.mock.calls[0]![0])).not.toContain('P2002')
		expect(JSON.stringify(mock.json.mock.calls[0]![0])).not.toContain('email')

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('error')
		expect(line.context).toBe('PrismaFilter')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2002', prismaMeta: { target: ['email'] } })
		expect(typeof (line.metadata as Record<string, unknown>).stack).toBe('string')
	})

	it('maps P2002 without a target to 500 INTERNAL_ERROR', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost()

		filter.catch(createError('P2002'), mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'INTERNAL_ERROR', message: en.INTERNAL_ERROR }),
		)
	})

	it('maps P2025 and other codes to 500 INTERNAL_ERROR', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(createError('P2025'), mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ ok: false, error: 'INTERNAL_ERROR', message: en.INTERNAL_ERROR }),
		)

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('error')
		expect(line.metadata).toMatchObject({ prismaCode: 'P2025' })
	})

	it('localizes the idempotency message in Persian', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost('fa')

		filter.catch(createError('P2002', { target: ['customerId', 'idempotencyKey'] }), mock.host)

		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: fa.IDEMPOTENCY_CONFLICT }),
		)
	})

	it('localizes the generic message in Persian for other Prisma errors', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost('fa-IR')

		filter.catch(createError('P2025'), mock.host)

		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: fa.INTERNAL_ERROR }),
		)
	})

	it('does nothing when headers are already sent', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()
		const response = mock.host.switchToHttp().getResponse<{ headersSent: boolean }>()
		response.headersSent = true

		filter.catch(createError('P2025'), mock.host)

		expect(mock.status).not.toHaveBeenCalled()
		expect(chunks).toHaveLength(0)
	})
})
