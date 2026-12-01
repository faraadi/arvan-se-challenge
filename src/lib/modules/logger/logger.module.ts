import { Global, Module } from '@nestjs/common'

import { loggingConfig } from '@/configs/logging.config'
import { AppLogger } from '@/lib/modules/logger/logger.service'

@Global()
@Module({
	providers: [
		{
			provide: AppLogger,
			useFactory: (): AppLogger => {
				const config = loggingConfig()

				return new AppLogger({
					level: config.level,
					dir: config.dir,
					retentionDays: config.retentionDays,
				})
			},
		},
	],
	exports: [AppLogger],
})
export class LoggerModule {}
