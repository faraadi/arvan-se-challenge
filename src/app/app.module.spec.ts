import request from 'supertest'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'

import type { Server } from 'node:http'
import type { INestApplication } from '@nestjs/common'

/**
 * `.env` is present locally, but a clean checkout (and CI) may not have one.
 * Set a harmless value before AppModule is imported so ConfigModule validates
 * without any database contact; assertions never depend on machine env.
 */
const FALLBACK_DATABASE_URL
	= 'postgresql://postgres:postgres@localhost:5432/capacity_test'

describe('AppModule', () => {
	let app: INestApplication
	let previousDatabaseUrl: string | undefined
	let queryRaw: ReturnType<typeof vi.fn>

	beforeAll(async () => {
		previousDatabaseUrl = process.env.DATABASE_URL
		process.env.DATABASE_URL = FALLBACK_DATABASE_URL
		queryRaw = vi.fn().mockResolvedValue([{ '?column?': 1 }])

		const { AppModule } = await import('@/app/app.module')
		const moduleRef = await Test.createTestingModule({
			imports: [AppModule],
		})
			.overrideProvider(PrismaService)
			.useValue({ $queryRaw: queryRaw })
			.compile()

		app = moduleRef.createNestApplication()
		await app.init()
	})

	afterAll(async () => {
		if (previousDatabaseUrl === undefined) {
			delete process.env.DATABASE_URL
		}
		else {
			process.env.DATABASE_URL = previousDatabaseUrl
		}
		await app.close()
	})

	it('serves GET /healthz in the success envelope', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/healthz')
			.expect(200)

		expect(response.body).toEqual({ data: { status: 'ok' }, meta: {}, ok: true })
	})

	it('echoes and honors X-Request-Id', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/healthz')
			.set('X-Request-Id', 'plan003-spec')
			.expect(200)

		expect(response.headers['x-request-id']).toBe('plan003-spec')
	})

	it('serves GET /readyz with the database up', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/readyz')
			.expect(200)

		expect(response.body).toEqual({
			data: { status: 'ok', database: 'up' },
			meta: {},
			ok: true,
		})
	})

	it('maps a failed readiness probe to a 5xx envelope', async () => {
		queryRaw.mockRejectedValueOnce(new Error('connection refused'))

		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/readyz')
			.expect(503)

		expect(response.body).toMatchObject({ ok: false, error: 'INTERNAL_ERROR' })
	})

	it('serves GET /metrics as raw Prometheus text', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/metrics')
			.expect(200)

		expect(response.headers['content-type']).toContain('text/plain')
		expect(response.text).toContain('http_requests_total')
	})

	it('serves a Bearer-token request successfully with the envelope intact', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/healthz')
			.set('Authorization', 'Bearer plan003-token')
			.expect(200)

		expect(response.body).toEqual({ data: { status: 'ok' }, meta: {}, ok: true })
	})

	it('maps an unknown route to the 404 envelope', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/definitely-not-a-route')
			.expect(404)

		expect(response.body).toMatchObject({ ok: false, error: 'NOT_FOUND' })
	})
})
