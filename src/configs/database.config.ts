import { ConfigType, registerAs } from '@nestjs/config'

export const databaseConfig = registerAs('database', () => {
	const url = process.env.DATABASE_URL
	if (!url) {
		throw new Error('Missing required environment variable: DATABASE_URL')
	}
	if (!url.startsWith('postgres')) {
		throw new Error(
			'Invalid value for DATABASE_URL: expected a postgres:// or postgresql:// URL',
		)
	}
	return { url, testUrl: process.env.TEST_DATABASE_URL }
})

export type DatabaseConfig = ConfigType<typeof databaseConfig>
