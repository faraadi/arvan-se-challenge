import '../../integration/support/env'

import { Test } from '@nestjs/testing'

import { configureApp } from '@/main'
import { AppModule } from '@/app/app.module'

import type { INestApplication } from '@nestjs/common'

export interface E2eApp {
	app: INestApplication
	close: () => Promise<void>
}

/**
 * Boots the real AppModule through the REAL runtime boundary — `configureApp`
 * from `main.ts` (global `/v1` prefix with the ops probes excluded, and the
 * single envelope validation pipe). The `require.main === module` guard in
 * `main.ts` makes that import side-effect-free, so the tests can never drift
 * from what production actually runs. Callers must run `ensureDatabase()` in
 * `beforeAll` first — it migrates and seeds the test database exactly once,
 * even across sequential file runs.
 */
export async function createApp(): Promise<E2eApp> {
	const moduleRef = await Test.createTestingModule({
		imports: [AppModule],
	}).compile()

	const app = moduleRef.createNestApplication()

	configureApp(app)
	await app.init()

	return {
		app,
		close: () => app.close(),
	}
}
