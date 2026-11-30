import request from 'supertest'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { HEALTH_OK } from '@/types'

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

	beforeAll(async () => {
		previousDatabaseUrl = process.env.DATABASE_URL
		process.env.DATABASE_URL = FALLBACK_DATABASE_URL

		const { AppModule } = await import('@/app/app.module')
		const moduleRef = await Test.createTestingModule({
			imports: [AppModule],
		}).compile()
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

	it('serves GET /healthz', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/healthz')
			.expect(200)

		expect(response.body).toEqual({ ok: HEALTH_OK })
	})
})
