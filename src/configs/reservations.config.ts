import { ConfigType, registerAs } from '@nestjs/config'

export const reservationsConfig = registerAs('reservations', () => ({
	defaultTtlSeconds:
		parseInt(process.env.RESERVATION_DEFAULT_TTL_SECONDS ?? '', 10) || 900,
	sweepIntervalSeconds:
		parseInt(process.env.SWEEP_INTERVAL_SECONDS ?? '', 10) || 30,
	sweepLeaseMs: parseInt(process.env.SWEEP_LEASE_MS ?? '', 10) || 60000,
}))

export type ReservationsConfig = ConfigType<typeof reservationsConfig>
