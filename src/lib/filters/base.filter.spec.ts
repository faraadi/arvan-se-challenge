import { join } from 'node:path'
import { Writable } from 'node:stream'

import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'
import { type ArgumentsHost } from '@nestjs/common'
import { AcceptLanguageResolver, I18nJsonLoader, I18nModule } from 'nestjs-i18n'

import en from '@/i18n/locales/en/error.json'
import fa from '@/i18n/locales/fa/error.json'
import { BaseFilter } from '@/lib/filters/base.filter'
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

async function createFilter(): Promise<{ filter: BaseFilter, chunks: string[] }> {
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
		providers: [{ provide: LoggerService, useValue: logger }, BaseFilter],
	}).compile()

	return { filter: moduleRef.get(BaseFilter), chunks }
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

describe('BaseFilter', () => {
	it('maps a plain Error to 500 INTERNAL_ERROR without leaking the message', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch(new Error('secret internal detail'), mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.INTERNAL_ERROR,
			error: 'INTERNAL_ERROR',
		})
		expect(JSON.stringify(mock.json.mock.calls[0]![0])).not.toContain('secret internal detail')

		expect(chunks).toHaveLength(1)
		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('error')
		expect(line.context).toBe('BaseFilter')
		expect(line.metadata).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, path: '/boom', method: 'GET' })
		expect(typeof (line.metadata as Record<string, unknown>).stack).toBe('string')
	})

	it('maps a non-Error throw to 500 INTERNAL_ERROR without a stack', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()

		filter.catch('a plain string', mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(mock.json).toHaveBeenCalledWith({
			data: null,
			meta: {},
			ok: false,
			message: en.INTERNAL_ERROR,
			error: 'INTERNAL_ERROR',
		})
		expect(JSON.stringify(mock.json.mock.calls[0]![0])).not.toContain('a plain string')

		const line = JSON.parse(chunks[0]!) as Record<string, unknown>

		expect(line.level).toBe('error')
		expect(line.metadata).not.toHaveProperty('stack')
	})

	it('maps an object throw to 500 without leaking its contents', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost()

		filter.catch({ secret: 'do-not-leak' }, mock.host)

		expect(mock.status).toHaveBeenCalledWith(500)
		expect(JSON.stringify(mock.json.mock.calls[0]![0])).not.toContain('do-not-leak')
	})

	it('localizes the generic message in Persian', async () => {
		const { filter } = await createFilter()
		const mock = createMockHost('fa')

		filter.catch(new Error('boom'), mock.host)

		expect(mock.json).toHaveBeenCalledWith(
			expect.objectContaining({ message: fa.INTERNAL_ERROR }),
		)
	})

	it('does nothing when headers are already sent', async () => {
		const { filter, chunks } = await createFilter()
		const mock = createMockHost()
		const response = mock.host.switchToHttp().getResponse<{ headersSent: boolean }>()
		response.headersSent = true

		filter.catch(new Error('boom'), mock.host)

		expect(mock.status).not.toHaveBeenCalled()
		expect(chunks).toHaveLength(0)
	})
})
