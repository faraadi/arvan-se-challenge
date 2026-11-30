import { ConfigType, registerAs } from '@nestjs/config'

export const throttlingConfig = registerAs('throttling', () => ({
	globalPerMin:
		parseInt(process.env.THROTTLE_GLOBAL_PER_MIN ?? '', 10) || 300,
	submitPerMin:
		parseInt(process.env.THROTTLE_SUBMIT_PER_MIN ?? '', 10) || 30,
	capacityViewPerMin:
		parseInt(process.env.THROTTLE_CAPACITY_VIEW_PER_MIN ?? '', 10) || 120,
}))

export type ThrottlingConfig = ConfigType<typeof throttlingConfig>
