import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { appConfig } from '@/configs/app.config'
import { loggingConfig } from '@/configs/logging.config'
import { databaseConfig } from '@/configs/database.config'
import { throttlingConfig } from '@/configs/throttling.config'
import { reservationsConfig } from '@/configs/reservations.config'

const KEYS = [
	'DATABASE_URL',
	'TEST_DATABASE_URL',
	'PORT',
	'RESERVATION_DEFAULT_TTL_SECONDS',
	'SWEEP_INTERVAL_SECONDS',
	'SWEEP_LEASE_MS',
	'LOG_LEVEL',
	'LOG_DIR',
	'LOG_RETENTION_DAYS',
	'THROTTLE_GLOBAL_PER_MIN',
	'THROTTLE_SUBMIT_PER_MIN',
	'THROTTLE_CAPACITY_VIEW_PER_MIN',
] as const

const saved = new Map<string, string | undefined>()

beforeEach(() => {
	for (const key of KEYS) {
		saved.set(key, process.env[key])
		Reflect.deleteProperty(process.env, key)
	}
})

afterEach(() => {
	for (const [key, value] of saved) {
		if (value === undefined) {
			Reflect.deleteProperty(process.env, key)
		}
		else {
			process.env[key] = value
		}
	}
	saved.clear()
})

describe('config factories', () => {
	it('fails at startup when DATABASE_URL is missing', () => {
		expect(() => databaseConfig()).toThrow(
			/Missing required environment variable: DATABASE_URL/,
		)
	})

	it('rejects a non-postgres URL', () => {
		process.env.DATABASE_URL = 'mysql://user:pass@localhost:3306/db'
		expect(() => databaseConfig()).toThrow(/Invalid value for DATABASE_URL/)
	})

	it('keeps the connection strings', () => {
		process.env.DATABASE_URL
			= 'postgresql://user:pass@localhost:5432/capacity'
		process.env.TEST_DATABASE_URL
			= 'postgresql://user:pass@localhost:5433/capacity_test'
		expect(databaseConfig()).toEqual({
			url: 'postgresql://user:pass@localhost:5432/capacity',
			testUrl: 'postgresql://user:pass@localhost:5433/capacity_test',
		})
	})

	it('applies the inline defaults', () => {
		expect(appConfig()).toEqual({ port: 3000 })
		expect(reservationsConfig()).toEqual({
			defaultTtlSeconds: 900,
			sweepIntervalSeconds: 30,
			sweepLeaseMs: 60000,
		})
		expect(loggingConfig()).toEqual({
			level: 'info',
			dir: 'logs',
			retentionDays: 14,
		})
		expect(throttlingConfig()).toEqual({
			globalPerMin: 300,
			submitPerMin: 30,
			capacityViewPerMin: 120,
		})
	})

	it('parses explicit values', () => {
		process.env.PORT = '8080'
		process.env.SWEEP_INTERVAL_SECONDS = '5'
		process.env.SWEEP_LEASE_MS = '1000'
		process.env.LOG_LEVEL = 'http'
		expect(appConfig()).toEqual({ port: 8080 })
		expect(reservationsConfig()).toEqual({
			defaultTtlSeconds: 900,
			sweepIntervalSeconds: 5,
			sweepLeaseMs: 1000,
		})
		expect(loggingConfig().level).toBe('http')
	})
})
