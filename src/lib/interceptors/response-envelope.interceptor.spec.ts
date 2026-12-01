import request from 'supertest'
import { Test } from '@nestjs/testing'
import { APP_INTERCEPTOR } from '@nestjs/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Controller, Get, type INestApplication } from '@nestjs/common'

import { withMeta } from '@/lib/utils/envelope'
import { RawResponse } from '@/lib/decorators/raw-response.decorator'
import { ResponseEnvelopeInterceptor } from '@/lib/interceptors/response-envelope.interceptor'

import type { Server } from 'node:http'

@Controller('test')
class TestController {
	@Get('wrapped')
	wrapped(): { id: string } {
		return { id: '1' }
	}

	@Get('empty')
	empty(): undefined {
		return undefined
	}

	@Get('cursor-meta')
	cursorMeta() {
		return withMeta({ id: '1' }, { nextCursor: 'abc', hasMore: true })
	}

	@Get('offset-meta')
	offsetMeta() {
		return withMeta({ items: [] }, { limit: 50, offset: 0, total: 123 })
	}

	@Get('raw')
	@RawResponse()
	raw(): string {
		return 'plain-text'
	}
}

describe('ResponseEnvelopeInterceptor', () => {
	let app: INestApplication

	beforeAll(async () => {
		const moduleRef = await Test.createTestingModule({
			controllers: [TestController],
			providers: [{ provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }],
		}).compile()

		app = moduleRef.createNestApplication()
		await app.init()
	})

	afterAll(async () => {
		await app.close()
	})

	it('wraps a controller return in the success envelope', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/test/wrapped')
			.expect(200)

		expect(response.body).toEqual({ data: { id: '1' }, meta: {}, ok: true })
	})

	it('maps undefined to data: null', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/test/empty')
			.expect(200)

		expect(response.body).toEqual({ data: null, meta: {}, ok: true })
	})

	it('carries cursor-style pagination meta from withMeta', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/test/cursor-meta')
			.expect(200)

		expect(response.body).toEqual({
			data: { id: '1' },
			meta: { nextCursor: 'abc', hasMore: true },
			ok: true,
		})
	})

	it('carries offset-style pagination meta from withMeta', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/test/offset-meta')
			.expect(200)

		expect(response.body).toEqual({
			data: { items: [] },
			meta: { limit: 50, offset: 0, total: 123 },
			ok: true,
		})
	})

	it('passes @RawResponse() streams through untouched', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/test/raw')
			.expect(200)

		expect(response.text).toBe('plain-text')
	})
})
