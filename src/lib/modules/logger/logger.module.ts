import { ConfigService } from '@nestjs/config'
import { Global, Module } from '@nestjs/common'

import { LoggerService } from '@/lib/modules/logger/logger.service'

@Global()
@Module({
	providers: [
		{
			provide: LoggerService,
			useFactory: (configService: ConfigService): LoggerService =>
				new LoggerService({
					level: configService.getOrThrow<string>('logging.level'),
					dir: configService.get<string>('logging.dir') ?? 'logs',
					retentionDays: configService.get<number>('logging.retentionDays') ?? 14,
				}),
			inject: [ConfigService],
		},
	],
	exports: [LoggerService],
})
export class LoggerModule {}
