import { ConfigType, registerAs } from '@nestjs/config'

export const appConfig = registerAs('app', () => ({
	port: parseInt(process.env.PORT ?? '', 10) || 3000,
}))

export type AppConfig = ConfigType<typeof appConfig>
