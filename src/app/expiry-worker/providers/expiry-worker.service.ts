import { Interval } from '@nestjs/schedule'
import { ConfigService } from '@nestjs/config'
import { Inject, Injectable } from '@nestjs/common'

import { LoggerService } from '@/lib/modules/logger/logger.service'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { SWEEP_NAME, sweepIntervalMs } from '@/app/expiry-worker/expiry-worker.constant'

import type { SweepCycleOutcome } from '@/app/expiry-worker/types/expiry-worker.types'

/**
 * * The periodic expiry sweep. Each cycle first takes the `worker_lock` lease as
 * * The lease is ownership, not correctness (ADR 0014): a duplicate cycle is a
 */
@Injectable()
export class ExpiryWorkerService {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Inject(RequestsService) private readonly requests: RequestsService,
		@Inject(MetricsService) private readonly metrics: MetricsService,
		@Inject(LoggerService) private readonly logger: LoggerService,
		@Inject(ConfigService) private readonly configService: ConfigService,
	) {}

	/** * One cycle: lease, then the claim loop, then metrics. A failed expiry ends */
	async runCycle(): Promise<SweepCycleOutcome> {
		const startedAt = Date.now()
		const now = new Date()
		const leaseUntil = new Date(now.getTime() + this.configService.getOrThrow<number>('reservations.sweepLeaseMs'))

		const lease = await this.prisma.workerLock.updateMany({
			where: { name: SWEEP_NAME, lockedUntil: { lte: now } },
			data: { lockedUntil: leaseUntil },
		})

		if (lease.count === 0) {
			this.metrics.recordSweepCycle('skipped')
			this.logger.info('Expiry sweep skipped: lease held by another instance', ExpiryWorkerService.name)

			return { result: 'skipped', expired: 0 }
		}

		this.metrics.recordSweepCycle('run')

		try {
			return await this.drainExpired(now, startedAt)
		}
		finally {
			await this.releaseLease(leaseUntil)
		}
	}

	/** * The claim loop. Candidate ids already attempted in this cycle are skipped */
	private async drainExpired(now: Date, startedAt: number): Promise<SweepCycleOutcome> {
		const attempted = new Set<string>()

		let expired = 0
		let sawCandidate = false

		for (;;) {
			const candidate = await this.prisma.request.findFirst({
				where: { status: 'RESERVED', expiry: { lte: now } },
				orderBy: [{ expiry: 'asc' }, { id: 'asc' }],
				select: { id: true },
			})

			if (candidate === null) {
				break
			}

			if (attempted.has(candidate.id)) {
				break
			}

			attempted.add(candidate.id)
			sawCandidate = true

			try {
				if (await this.requests.expireOne(candidate.id)) {
					expired += 1
				}
			}
			catch (error) {
				// A poison row stops this cycle but must not kill the scheduler;
				// whatever expired before the failure is still accounted for.
				if (expired > 0) {
					this.metrics.recordSweepExpired(expired)
				}

				this.logger.error('Expiry sweep stopped on a failed request expiry', ExpiryWorkerService.name, {
					error: error instanceof Error ? error.message : String(error),
					expired,
					requestId: candidate.id,
				})

				return { result: 'run', expired }
			}
		}

		if (expired > 0) {
			this.metrics.recordSweepExpired(expired)
		}
		else if (!sawCandidate) {
			this.metrics.recordSweepNoop()
		}

		this.metrics.markSweepRun()
		this.logger.info('Expiry sweep completed', ExpiryWorkerService.name, {
			durationMs: Date.now() - startedAt,
			expired,
		})

		return { result: 'run', expired }
	}

	/** * Hands the lease back, conditionally on still holding this very deadline: if */
	private async releaseLease(leaseUntil: Date): Promise<void> {
		try {
			await this.prisma.workerLock.updateMany({
				where: { name: SWEEP_NAME, lockedUntil: leaseUntil },
				data: { lockedUntil: new Date(0) },
			})
		}
		catch (error) {
			this.logger.warn('Expiry sweep lease release failed; it will expire naturally', ExpiryWorkerService.name, {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	/** Scheduler boundary: a failed cycle is logged, never an unhandled rejection. */
	@Interval('sweep', sweepIntervalMs)
	private async scheduledCycle(): Promise<void> {
		try {
			await this.runCycle()
		}
		catch (error) {
			this.logger.error('Expiry sweep cycle failed', ExpiryWorkerService.name, {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
}
