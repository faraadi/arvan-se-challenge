import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'

import { HealthController } from '@/app/app.controller'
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
	],
	controllers: [HealthController],
})
export class AppModule {}
