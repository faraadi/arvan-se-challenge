import { join } from 'node:path'

import request from 'supertest'
import { Test } from '@nestjs/testing'
import { ConfigService, ConfigModule } from '@nestjs/config'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Controller, Get, type INestApplication } from '@nestjs/common'
import { AcceptLanguageResolver, I18nJsonLoader, I18nModule } from 'nestjs-i18n'

import { OpsModule } from '@/app/ops/ops.module'
import { HttpModule } from '@/lib/modules/http/http.module'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { ThrottleBucket } from '@/app/ops/decorators/throttle-bucket.decorator'

import type { Server } from 'node:http'

@Controller('probe')
class ProbeController {
	@Get('free')
	free(): { ok: boolean } {
		return { ok: true }
	}

	@Get('submit')
	@ThrottleBucket('submit')
	submit(): { ok: boolean } {
		return { ok: true }
	}
}

describe('OpsController', () => {
	let app: INestApplication
	let queryRaw: ReturnType<typeof vi.fn>

	beforeAll(async () => {
		queryRaw = vi.fn().mockResolvedValue([{ '?column?': 1 }])

		const moduleRef = await Test.createTestingModule({
			imports: [
				ConfigModule.forRoot({ isGlobal: true }),
				// The filters inject I18nService; HttpModule alone does not provide it.
				I18nModule.forRoot({
					fallbackLanguage: 'en',
					loader: I18nJsonLoader,
					loaderOptions: {
						path: join(process.cwd(), 'src/i18n/locales'),
						watch: false,
					},
					resolvers: [new AcceptLanguageResolver()],
				}),
				OpsModule,
				HttpModule,
			],
			controllers: [ProbeController],
		})
			.overrideProvider(PrismaService)
			.useValue({ $queryRaw: queryRaw })
			// The throttler module's bucket limits come from ConfigService; the
			// override pins them here without importing the config factories.
			.overrideProvider(ConfigService)
			.useValue({
				get: (key: string) => ({
					'logging.dir': 'logs',
					'logging.retentionDays': 1,
				})[key],
				getOrThrow: (key: string) => {
					const values: Record<string, string | number> = {
						'throttling.globalPerMin': 1000,
						'throttling.submitPerMin': 2,
						'throttling.capacityViewPerMin': 120,
						'logging.level': 'silent',
						'logging.dir': 'logs',
						'logging.retentionDays': 1,
					}
					const value = values[key]
					if (value === undefined) {
						throw new Error(`unexpected config key: ${key}`)
					}

					return value
				},
			})
			.compile()

		app = moduleRef.createNestApplication()
		await app.init()
	})

	afterAll(async () => {
		await app.close()
	})

	it('serves GET /healthz in the success envelope', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/healthz')
			.expect(200)

		expect(response.body).toEqual({ data: { status: 'ok' }, meta: {}, ok: true })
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

	it('maps a failed readiness probe to a 503 envelope', async () => {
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
		expect(response.headers['content-type']).toContain('version=0.0.4')
		expect(response.text).toContain('http_requests_total')
	})

	it('leaves routes without a named bucket unthrottled', async () => {
		for (let index = 0; index < 4; index += 1) {
			const response = await request(app.getHttpServer() as unknown as Server)
				.get('/probe/free')
				.expect(200)

			expect(response.body).toEqual({ data: { ok: true }, meta: {}, ok: true })
		}
	})

	it('returns the envelope and Retry-After once the named bucket is exceeded', async () => {
		await request(app.getHttpServer() as unknown as Server)
			.get('/probe/submit')
			.expect(200)
		await request(app.getHttpServer() as unknown as Server)
			.get('/probe/submit')
			.expect(200)

		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/probe/submit')
			.expect(429)

		expect(response.body).toMatchObject({ ok: false, error: 'RATE_LIMITED' })
		expect(response.headers['retry-after']).toBeDefined()

		const retryAfter = Number(response.headers['retry-after'])

		expect(Number.isInteger(retryAfter)).toBe(true)
		expect(retryAfter).toBeGreaterThan(0)
	})
})
