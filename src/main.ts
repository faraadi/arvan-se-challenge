import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'
import { apiReference } from '@scalar/nestjs-api-reference'
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger'

import { AppModule } from '@/app/app.module'
import { LoggerService } from '@/lib/modules/logger/logger.service'
import { EnvelopeValidationPipe } from '@/lib/pipes/envelope-validation.pipe'

import type { INestApplication } from '@nestjs/common'

/** The runtime boundary the e2e support shares: the `/v1` prefix (ops probes stay at the root, ADR 0016) and the global validation boundary. */
export function configureApp(app: INestApplication): void {
	app.setGlobalPrefix('v1', { exclude: ['healthz', 'readyz', 'metrics'] })
	app.useGlobalPipes(new EnvelopeValidationPipe())
}

/**
 * Builds the OpenAPI document (the wire-name contract) and serves it twice:
 * Scalar's UI at `/docs`, the raw JSON at `/docs-json`. Paths carry `/v1`
 * (no `ignoreGlobalPrefix`); the root-level ops probes stay out of the spec
 * (ADR 0016 — ops surface, not API contract).
 */
export function configureOpenApi(app: INestApplication): OpenAPIObject {
	const config = new DocumentBuilder()
		.setTitle('Arvan Capacity Allocation API')
		.setDescription(
			'Cloud resource-capacity management: view advisory availability, submit '
			+ 'capacity requests (the six allocation gates run at submit), and drive '
			+ 'the request lifecycle. Every endpoint lives under `/v1`; every '
			+ 'response — success or error — carries the '
			+ '`{ data, meta, ok, message?, error? }` envelope (ADR 0015).',
		)
		.addBearerAuth()
		.setVersion('1.0.0')
		.build()

	const document = SwaggerModule.createDocument(app, config)

	document.paths = Object.fromEntries(
		Object.entries(document.paths).filter(([path]) => path.startsWith('/v1/')),
	)

	// Scalar's UI; the raw document stays machine-readable at `/docs-json`
	// (an adapter-level route — `SwaggerModule.setup` is gone with the UI).
	app.use('/docs', apiReference({ pageTitle: 'ArvanCloud Capacity Allocation API', content: document }))
	app.getHttpAdapter().get('/docs-json', (
		_req: unknown,
		res: { json: (body: unknown) => unknown },
	): unknown => res.json(document))

	return document
}

async function bootstrap(): Promise<void> {
	const app = await NestFactory.create(AppModule)
	app.enableShutdownHooks()
	configureApp(app)
	configureOpenApi(app)

	const configService = app.get(ConfigService)
	const loggerService = app.get(LoggerService)
	const port = configService.get<number>('app.port') ?? 3000

	try {
		await app.listen(port)
		loggerService.log(`Listening on http://127.0.0.1:${String(port)}`, 'Bootstrap')
	}
	catch (error: unknown) {
		// Container is up here: the structured logger carries the failure.
		loggerService.error('Application failed to start', 'Bootstrap', {
			error: error instanceof Error ? error.stack : String(error),
		})
		throw error
	}
}

// The guard keeps importing `main.ts` (the e2e specs do, for `configureOpenApi`)
// from booting a server: false under vitest, true for `node dist/src/main.js`.
// The container may not exist (NestFactory.create itself failed) — hence stderr.
if (require.main === module) {
	void bootstrap().catch((error: unknown) => {
		process.stderr.write(`Application failed to start: ${error instanceof Error ? error.stack : String(error)}\n`)
		process.exitCode = 1
	})
}
