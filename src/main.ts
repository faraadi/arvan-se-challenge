import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'

import { AppModule } from '@/app/app.module'

async function bootstrap(): Promise<void> {
	const app = await NestFactory.create(AppModule)
	app.enableShutdownHooks()

	const config = app.get(ConfigService)
	const port = config.get<number>('app.port') ?? 3000

	await app.listen(port)
	Logger.log(`Listening on http://127.0.0.1:${String(port)}`, 'Bootstrap')
}

void bootstrap().catch((error: unknown) => {
	Logger.error(
		'Application failed to start',
		error instanceof Error ? error.stack : String(error),
		'Bootstrap',
	)
	process.exitCode = 1
})
