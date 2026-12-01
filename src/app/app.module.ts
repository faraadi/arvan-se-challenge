import { join } from 'node:path'

import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { AcceptLanguageResolver, I18nJsonLoader, I18nModule } from 'nestjs-i18n'

import { OpsModule } from '@/app/ops/ops.module'
import { HttpModule } from '@/lib/modules/http/http.module'
import { CatalogModule } from '@/app/catalog/catalog.module'
import { CapacityModule } from '@/app/capacity/capacity.module'
import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { ContractsModule } from '@/app/contracts/contracts.module'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { ExpiryWorkerModule } from '@/app/expiry-worker/expiry-worker.module'
import {
	appConfig,
	databaseConfig,
	loggingConfig,
	reservationsConfig,
	throttlingConfig,
} from '@/configs'

@Module({
	imports: [
		ConfigModule.forRoot({
			isGlobal: true,
			cache: true,
			load: [
				databaseConfig,
				appConfig,
				reservationsConfig,
				loggingConfig,
				throttlingConfig,
			],
		}),
		I18nModule.forRoot({
			fallbackLanguage: 'en',
			loader: I18nJsonLoader,
			loaderOptions: {
				path: join(process.cwd(), 'src/i18n/locales'),
				watch: false,
			},
			resolvers: [new AcceptLanguageResolver()],
		}),
		PrismaModule,
		LoggerModule,
		MetricsModule,
		HttpModule,
		OpsModule,
		CatalogModule,
		CapacityModule,
		ContractsModule,
		ExpiryWorkerModule,
	],
})
export class AppModule {}
