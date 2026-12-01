import { Test } from '@nestjs/testing'
import { ConfigService } from '@nestjs/config'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LoggerService } from '@/lib/modules/logger/logger.service'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { ExpiryWorkerService } from '@/app/expiry-worker/providers/expiry-worker.service'

import type { Mock } from 'vitest'

const NOW = new Date('2026-01-01T00:00:00.000Z')

const RESERVATIONS = {
	defaultTtlSeconds: 900,
	sweepLeaseMs: 60_000,
}

/** Acquire narrows the deadline with `lte`; release matches the exact deadline. */
interface LeaseUpdateInput {
	where: { name: string, lockedUntil: Date | { lte: Date } }
	data: { lockedUntil: Date }
}

interface CandidateQueryInput {
	where: { status: string, expiry: { lte: Date } }
	orderBy: ({ expiry: 'asc' } | { id: 'asc' })[]
	select: { id: boolean }
}

interface PrismaMock {
	workerLock: { updateMany: Mock<(input: LeaseUpdateInput) => Promise<{ count: number }>> }
	request: { findFirst: Mock<(input: CandidateQueryInput) => Promise<{ id: string } | null>> }
}

interface RequestsServiceMock {
	expireOne: Mock<(id: string) => Promise<boolean>>
}

interface MetricsServiceMock {
	recordSweepCycle: Mock<(result: 'run' | 'skipped') => void>
	recordSweepExpired: Mock<(count?: number) => void>
	recordSweepNoop: Mock<(count?: number) => void>
	markSweepRun: Mock<(timestamp?: number) => void>
}

interface LoggerServiceMock {
	info: Mock<(message: string, context: string, metadata?: Record<string, unknown>) => void>
	warn: Mock<(message: string, context: string, metadata?: Record<string, unknown>) => void>
	error: Mock<(message: string, context: string, metadata?: Record<string, unknown>) => void>
}

interface ConfigServiceMock {
	getOrThrow: Mock<(key: string) => unknown>
}

interface ServiceFixture {
	service: ExpiryWorkerService
	prisma: PrismaMock
	requests: RequestsServiceMock
	metrics: MetricsServiceMock
	logger: LoggerServiceMock
	config: ConfigServiceMock
}

async function createFixture(): Promise<ServiceFixture> {
	const prisma: PrismaMock = {
		workerLock: { updateMany: vi.fn() },
		request: { findFirst: vi.fn() },
	}
	const requests: RequestsServiceMock = { expireOne: vi.fn() }
	const metrics: MetricsServiceMock = {
		recordSweepCycle: vi.fn(),
		recordSweepExpired: vi.fn(),
		recordSweepNoop: vi.fn(),
		markSweepRun: vi.fn(),
	}
	const logger: LoggerServiceMock = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
	const config: ConfigServiceMock = {
		getOrThrow: vi.fn((key: string) => {
			if (key === 'reservations.sweepLeaseMs') {
				return RESERVATIONS.sweepLeaseMs
			}

			throw new Error(`unexpected config key: ${key}`)
		}),
	}

	prisma.workerLock.updateMany.mockResolvedValue({ count: 1 })
	prisma.request.findFirst.mockResolvedValue(null)

	const moduleRef = await Test.createTestingModule({
		providers: [
			ExpiryWorkerService,
			{ provide: PrismaService, useValue: prisma },
			{ provide: RequestsService, useValue: requests },
			{ provide: MetricsService, useValue: metrics },
			{ provide: LoggerService, useValue: logger },
			{ provide: ConfigService, useValue: config },
		],
	}).compile()

	return {
		service: moduleRef.get(ExpiryWorkerService),
		prisma,
		requests,
		metrics,
		logger,
		config,
	}
}

describe('ExpiryWorkerService', () => {
	let fixture: ServiceFixture

	beforeEach(async () => {
		fixture = await createFixture()
	})

	describe('runCycle', () => {
		it('drains every candidate while the lease is held', async () => {
			fixture.prisma.request.findFirst
				.mockResolvedValueOnce({ id: 'request-1' })
				.mockResolvedValueOnce({ id: 'request-2' })
				.mockResolvedValueOnce(null)
			fixture.requests.expireOne.mockResolvedValueOnce(true).mockResolvedValueOnce(true)

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 2 })
			expect(fixture.requests.expireOne.mock.calls).toEqual([['request-1'], ['request-2']])
			expect(fixture.metrics.recordSweepCycle).toHaveBeenCalledWith('run')
			expect(fixture.metrics.recordSweepExpired).toHaveBeenCalledWith(2)
			expect(fixture.metrics.recordSweepNoop).not.toHaveBeenCalled()
			expect(fixture.metrics.markSweepRun).toHaveBeenCalledOnce()
			expect(fixture.prisma.workerLock.updateMany).toHaveBeenCalledTimes(2)
		})

		it('skips the cycle when another instance holds the lease', async () => {
			fixture.prisma.workerLock.updateMany.mockResolvedValue({ count: 0 })

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'skipped', expired: 0 })
			// A cycle that never took the lease must not release it.
			expect(fixture.prisma.workerLock.updateMany).toHaveBeenCalledOnce()
			expect(fixture.prisma.request.findFirst).not.toHaveBeenCalled()
			expect(fixture.requests.expireOne).not.toHaveBeenCalled()
			expect(fixture.metrics.recordSweepCycle).toHaveBeenCalledWith('skipped')
			expect(fixture.metrics.markSweepRun).not.toHaveBeenCalled()
			expect(fixture.logger.info).toHaveBeenCalledOnce()
		})

		it('records a no-op when there is nothing to expire', async () => {
			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 0 })
			expect(fixture.requests.expireOne).not.toHaveBeenCalled()
			expect(fixture.metrics.recordSweepCycle).toHaveBeenCalledWith('run')
			expect(fixture.metrics.recordSweepNoop).toHaveBeenCalledOnce()
			expect(fixture.metrics.recordSweepExpired).not.toHaveBeenCalled()
			expect(fixture.metrics.markSweepRun).toHaveBeenCalledOnce()
		})

		it('continues past a lost race without counting it as expired', async () => {
			fixture.prisma.request.findFirst
				.mockResolvedValueOnce({ id: 'request-1' })
				.mockResolvedValueOnce({ id: 'request-2' })
				.mockResolvedValueOnce(null)
			fixture.requests.expireOne.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 1 })
			expect(fixture.requests.expireOne.mock.calls).toEqual([['request-1'], ['request-2']])
			expect(fixture.metrics.recordSweepExpired).toHaveBeenCalledWith(1)
		})

		it('takes the lease for the configured TTL from the cycle clock and releases it', async () => {
			vi.useFakeTimers()
			vi.setSystemTime(NOW)

			try {
				await fixture.service.runCycle()

				const leaseUntil = new Date(NOW.getTime() + RESERVATIONS.sweepLeaseMs)
				const acquire = fixture.prisma.workerLock.updateMany.mock.calls[0]?.[0]
				const release = fixture.prisma.workerLock.updateMany.mock.calls[1]?.[0]
				const candidate = fixture.prisma.request.findFirst.mock.calls[0]?.[0]

				expect(acquire?.where).toEqual({
					name: 'sweep',
					lockedUntil: { lte: new Date(NOW) },
				})
				expect(acquire?.data.lockedUntil).toEqual(leaseUntil)
				expect(release?.where).toEqual({ name: 'sweep', lockedUntil: leaseUntil })
				expect(release?.data).toEqual({ lockedUntil: new Date(0) })
				expect(candidate?.where).toEqual({
					status: 'RESERVED',
					expiry: { lte: new Date(NOW) },
				})
			}
			finally {
				vi.useRealTimers()
			}
		})

		it('stops the claim loop when the same candidate cannot expire', async () => {
			// A backwards clock step leaves the row matching the frozen cycle
			// clock while `expireOne` refuses it; the cycle must not spin on it.
			fixture.prisma.request.findFirst.mockResolvedValue({ id: 'request-1' })
			fixture.requests.expireOne.mockResolvedValue(false)

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 0 })
			expect(fixture.prisma.request.findFirst).toHaveBeenCalledTimes(2)
			expect(fixture.requests.expireOne).toHaveBeenCalledTimes(1)
			expect(fixture.requests.expireOne).toHaveBeenCalledWith('request-1')
			expect(fixture.metrics.markSweepRun).toHaveBeenCalledOnce()
		})

		it('releases the lease even when a request expiry throws', async () => {
			fixture.prisma.request.findFirst.mockResolvedValueOnce({ id: 'request-1' })
			fixture.requests.expireOne.mockRejectedValueOnce(new Error('poison row'))

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 0 })
			expect(fixture.prisma.workerLock.updateMany).toHaveBeenCalledTimes(2)
			expect(fixture.prisma.workerLock.updateMany.mock.calls[1]?.[0].data)
				.toEqual({ lockedUntil: new Date(0) })
			expect(fixture.logger.warn).not.toHaveBeenCalled()
		})

		it('logs a failed release without masking the cycle outcome', async () => {
			fixture.prisma.workerLock.updateMany
				.mockResolvedValueOnce({ count: 1 })
				.mockRejectedValueOnce(new Error('lock down'))

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 0 })
			expect(fixture.metrics.markSweepRun).toHaveBeenCalledOnce()
			expect(fixture.logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('lease release failed'),
				ExpiryWorkerService.name,
				expect.objectContaining({ error: 'lock down' }),
			)
			expect(fixture.logger.error).not.toHaveBeenCalled()
		})

		it('stops the claim loop and logs when a request expiry throws', async () => {
			fixture.prisma.request.findFirst
				.mockResolvedValueOnce({ id: 'request-1' })
				.mockResolvedValueOnce({ id: 'request-2' })
			fixture.requests.expireOne
				.mockResolvedValueOnce(true)
				.mockRejectedValueOnce(new Error('poison row'))

			const outcome = await fixture.service.runCycle()

			expect(outcome).toEqual({ result: 'run', expired: 1 })
			expect(fixture.requests.expireOne).toHaveBeenCalledTimes(2)
			expect(fixture.prisma.request.findFirst).toHaveBeenCalledTimes(2)
			expect(fixture.metrics.recordSweepExpired).toHaveBeenCalledWith(1)
			expect(fixture.metrics.markSweepRun).not.toHaveBeenCalled()
			expect(fixture.logger.error).toHaveBeenCalledWith(
				expect.any(String),
				ExpiryWorkerService.name,
				expect.objectContaining({ expired: 1, requestId: 'request-2' }),
			)
		})
	})

	describe('scheduledCycle', () => {
		it('logs a failed cycle at the scheduler boundary', async () => {
			const scheduledCycle = (fixture.service as unknown as {
				scheduledCycle: () => Promise<void>
			}).scheduledCycle.bind(fixture.service)
			fixture.prisma.workerLock.updateMany.mockRejectedValue(new Error('database down'))

			await expect(scheduledCycle()).resolves.toBeUndefined()

			expect(fixture.logger.error).toHaveBeenCalledWith(
				'Expiry sweep cycle failed',
				ExpiryWorkerService.name,
				expect.objectContaining({ error: 'database down' }),
			)
		})
	})
})
