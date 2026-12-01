import { Writable } from 'node:stream'
import { EventEmitter } from 'node:events'

import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { LoggerService } from '@/lib/modules/logger/logger.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RequestLogMiddleware } from '@/lib/middlewares/request-log.middleware'

import type { NextFunction, Response } from 'express'
import type { AuthenticatedRequest } from '@/types/request.types'

interface LogLine {
	level?: string
	metadata?: Record<string, unknown>
}

class MockResponse extends EventEmitter {
	statusCode = 200
	private readonly headers: Record<string, string | number | string[]> = {}

	setHeader(name: string, value: string | number | string[]): void {
		this.headers[name.toLowerCase()] = value
	}

	getHeader(name: string): string | number | string[] | undefined {
		return this.headers[name.toLowerCase()]
	}
}

interface RequestOverrides {
	method?: string
	originalUrl?: string
	baseUrl?: string
	route?: { path: string }
	customerId?: string
	requestIdHeader?: string
	authorization?: string
}

function createRequest(overrides: RequestOverrides = {}): AuthenticatedRequest {
	const headers: Record<string, string | undefined> = {
		'x-request-id': overrides.requestIdHeader,
		'authorization': overrides.authorization,
	}

	return {
		method: overrides.method ?? 'GET',
		originalUrl: overrides.originalUrl ?? '/v1/requests?status=reserved',
		baseUrl: overrides.baseUrl ?? '',
		route: overrides.route,
		customer:
			overrides.customerId === undefined ? undefined : { id: overrides.customerId },
		requestId: undefined,
		header(name: string): string | undefined {
			return headers[name.toLowerCase()]
		},
	} as unknown as AuthenticatedRequest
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

async function createMiddleware(): Promise<{
	middleware: RequestLogMiddleware
	chunks: string[]
	metrics: MetricsService
}> {
	const { chunks, stream } = createMemoryDestination()
	// eslint-disable-next-line no-restricted-syntax -- unit fixture: a real LoggerService over a memory stream; no DI graph involved
	const logger = new LoggerService({
		level: 'info',
		dir: 'logs',
		retentionDays: 14,
		destination: stream,
	})

	const moduleRef = await Test.createTestingModule({
		providers: [
			{ provide: LoggerService, useValue: logger },
			MetricsService,
			RequestLogMiddleware,
		],
	}).compile()

	return {
		middleware: moduleRef.get(RequestLogMiddleware),
		chunks,
		metrics: moduleRef.get(MetricsService),
	}
}

describe('RequestLogMiddleware', () => {
	it('honors X-Request-Id, echoes it, and logs exactly one http line', async () => {
		const { middleware, chunks } = await createMiddleware()
		const request = createRequest({ requestIdHeader: 'provided-id' })
		const response = new MockResponse()
		const next = vi.fn()

		middleware.use(request, response as unknown as Response, next)

		expect(next).toHaveBeenCalledOnce()
		expect(request.requestId).toBe('provided-id')
		expect(response.getHeader('x-request-id')).toBe('provided-id')

		response.emit('finish')

		expect(chunks).toHaveLength(1)
		const line = JSON.parse(chunks[0]!) as LogLine

		expect(line.level).toBe('http')
		expect(line.metadata).toMatchObject({
			method: 'GET',
			path: '/v1/requests',
			status: 200,
			requestId: 'provided-id',
		})
		expect(line.metadata?.customerId).toBeUndefined()
		expect(typeof line.metadata?.duration).toBe('number')
	})

	it('generates a request id when the header is absent', async () => {
		const { middleware } = await createMiddleware()
		const request = createRequest()
		const response = new MockResponse()

		middleware.use(request, response as unknown as Response, vi.fn() as NextFunction)

		expect(request.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
		expect(response.getHeader('x-request-id')).toBe(request.requestId)
	})

	it('never logs an Authorization header or token', async () => {
		const { middleware, chunks } = await createMiddleware()
		const request = createRequest({ authorization: 'Bearer super-secret-token' })
		const response = new MockResponse()

		middleware.use(request, response as unknown as Response, vi.fn() as NextFunction)
		response.emit('finish')

		const raw = chunks[0]!

		expect(raw).not.toContain('Bearer')
		expect(raw).not.toContain('super-secret-token')
		expect(raw).not.toContain('authorization')
		expect((JSON.parse(raw) as LogLine).metadata).not.toHaveProperty('authorization')
	})

	it('records metrics with a bounded route template, never a raw id', async () => {
		const { middleware, metrics } = await createMiddleware()
		const observeHttpRequest = vi.spyOn(metrics, 'observeHttpRequest')
		const request = createRequest({
			originalUrl: '/v1/requests/abc-123',
			route: { path: '/v1/requests/:id' },
		})
		const response = new MockResponse()

		middleware.use(request, response as unknown as Response, vi.fn() as NextFunction)
		response.emit('finish')

		expect(observeHttpRequest).toHaveBeenCalledOnce()
		const observation = observeHttpRequest.mock.calls[0]?.[0]

		expect(observation).toMatchObject({
			method: 'GET',
			route: '/v1/requests/:id',
			status: 200,
		})
		expect(observation).not.toHaveProperty('abc-123')
	})

	it('reports unmatched routes without a template', async () => {
		const { middleware, metrics } = await createMiddleware()
		const observeHttpRequest = vi.spyOn(metrics, 'observeHttpRequest')
		const request = createRequest({ route: undefined })
		const response = new MockResponse()

		middleware.use(request, response as unknown as Response, vi.fn() as NextFunction)
		response.emit('finish')

		expect(observeHttpRequest.mock.calls[0]?.[0]).toMatchObject({ route: 'unmatched' })
	})
})
