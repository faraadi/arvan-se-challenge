import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'
import { Logger, type INestApplication } from '@nestjs/common'
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger'

import { AppModule } from '@/app/app.module'
import { EnvelopeValidationPipe } from '@/lib/pipes/envelope-validation.pipe'

/**
 * The runtime boundary shared by every entry point (the e2e support boots
 * the same rules): the global `/v1` prefix with the ops probes excluded —
 * they live at the root by design (ADR 0016) — and the single validation
 * boundary, whose rejections carry the envelope's boundary codes by request
 * location (query/path → `INVALID_QUERY`, body → `INVALID_BODY`).
 */
export function configureApp(app: INestApplication): void {
	app.setGlobalPrefix('v1', { exclude: ['healthz', 'readyz', 'metrics'] })
	app.useGlobalPipes(new EnvelopeValidationPipe())
}

/**
 * Serves the OpenAPI document at `/docs` (UI) and `/docs-json` (raw spec —
 * the wire-name contract, docs/design/api.md). `createDocument` is called
 * WITHOUT `ignoreGlobalPrefix` so every spec path carries `/v1`; the ops
 * probes stay out of the spec entirely (ADR 0016 — ops surface, not API
 * contract).
 */
export function configureSwagger(app: INestApplication): OpenAPIObject {
	const config = new DocumentBuilder()
		.setTitle('Arvan Capacity Allocation API')
		.setDescription(
			'Cloud resource-capacity management: view advisory availability, submit '
			+ 'capacity requests (the six allocation gates run at submit), and drive '
			+ 'the request lifecycle. Every endpoint lives under `/v1`; every '
			+ 'response — success or error — carries the '
			+ '`{ data, meta, ok, message?, error? }` envelope (ADR 0015).',
		)
		.setVersion('1.0.0')
		.build()

	const document = SwaggerModule.createDocument(app, config)

	// The document covers the `/v1` API surface only: the root-level ops
	// probes (`/healthz`, `/readyz`, `/metrics` — ADR 0016) are ops surface,
	// not API contract, so every non-`/v1` path the scanner picked up is
	// stripped here.
	document.paths = Object.fromEntries(
		Object.entries(document.paths).filter(([path]) => path.startsWith('/v1/')),
	)

	SwaggerModule.setup('docs', app, document)

	return document
}

async function bootstrap(): Promise<void> {
	const app = await NestFactory.create(AppModule)
	app.enableShutdownHooks()
	configureApp(app)
	configureSwagger(app)

	const config = app.get(ConfigService)
	const port = config.get<number>('app.port') ?? 3000

	await app.listen(port)
	Logger.log(`Listening on http://127.0.0.1:${String(port)}`, 'Bootstrap')
}

// The guard keeps importing `main.ts` (the OpenAPI spec does, for
// `configureSwagger`) from booting a server: false under vitest, true for
// `node dist/main.js`.
if (require.main === module) {
	void bootstrap().catch((error: unknown) => {
		Logger.error(
			'Application failed to start',
			error instanceof Error ? error.stack : String(error),
			'Bootstrap',
		)
		process.exitCode = 1
	})
}
