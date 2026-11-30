import { ConfigType, registerAs } from '@nestjs/config'

export const loggingConfig = registerAs('logging', () => ({
	level: process.env.LOG_LEVEL ?? 'info',
	dir: process.env.LOG_DIR ?? 'logs',
	retentionDays:
		parseInt(process.env.LOG_RETENTION_DAYS ?? '', 10) || 14,
}))

export type LoggingConfig = ConfigType<typeof loggingConfig>
