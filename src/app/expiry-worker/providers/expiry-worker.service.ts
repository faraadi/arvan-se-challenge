import { Interval } from '@nestjs/schedule'
import { ConfigService } from '@nestjs/config'
import { Inject, Injectable } from '@nestjs/common'

import { AppLogger } from '@/lib/modules/logger/logger.service'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { sweepIntervalMs } from '@/app/expiry-worker/expiry-worker.constant'

import type { ReservationsConfig } from '@/configs/reservations.config'

const LOG_CONTEXT = 'ExpiryWorker'

/** The worker name: the scheduler job and its seeded lease row. */
const SWEEP_NAME = 'sweep'

export interface SweepCycleOutcome {
	result: 'run' | 'skipped'
	expired: number
}

/**
 * The periodic expiry sweep. Each cycle first takes the `worker_lock` lease as
 * the cross-instance single-executor gate, then drains expired Reserved
 * requests one short transaction at a time via `RequestsService.expireOne`.
 *
 * The lease is ownership, not correctness (ADR 0014): a duplicate cycle is a
 * guarded no-op per request, so a cycle that outlives its lease only wastes
 * work. There is deliberately no process-local "is running" flag.
 */
@Injectable()
export class ExpiryWorkerService {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Inject(RequestsService) private readonly requests: RequestsService,
		@Inject(MetricsService) private readonly metrics: MetricsService,
		@Inject(AppLogger) private readonly logger: AppLogger,
		@Inject(ConfigService) private readonly config: ConfigService,
	) {}

	private get reservations(): ReservationsConfig {
		return this.config.getOrThrow<ReservationsConfig>('reservations')
	}

	/**
	 * One cycle: lease, then the claim loop, then metrics. A failed expiry ends
	 * this cycle without masking the error; the next interval retries the row.
	 * Every cycle that took the lease gives it back, so the cadence matches the
	 * fixed interval instead of the lease TTL.
	 */
	async runCycle(): Promise<SweepCycleOutcome> {
		const startedAt = Date.now()
		const now = new Date()
		const leaseUntil = new Date(now.getTime() + this.reservations.sweepLeaseMs)

		const lease = await this.prisma.workerLock.updateMany({
			where: { name: SWEEP_NAME, lockedUntil: { lte: now } },
			data: { lockedUntil: leaseUntil },
		})

		if (lease.count === 0) {
			this.metrics.recordSweepCycle('skipped')
			this.logger.info('Expiry sweep skipped: lease held by another instance', LOG_CONTEXT)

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

	/**
	 * The claim loop. Candidate ids already attempted in this cycle are skipped
	 * outright: a candidate that did not expire can still match the frozen cycle
	 * clock (a backwards step), and re-running it would spin without progress.
	 */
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

				this.logger.error('Expiry sweep stopped on a failed request expiry', LOG_CONTEXT, {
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
		this.logger.info('Expiry sweep completed', LOG_CONTEXT, {
			durationMs: Date.now() - startedAt,
			expired,
		})

		return { result: 'run', expired }
	}

	/**
	 * Hands the lease back, conditionally on still holding this very deadline: if
	 * the cycle overran and another instance took the lease, it keeps it. A
	 * failed release is not the cycle's failure — the lease simply expires.
	 */
	private async releaseLease(leaseUntil: Date): Promise<void> {
		try {
			await this.prisma.workerLock.updateMany({
				where: { name: SWEEP_NAME, lockedUntil: leaseUntil },
				data: { lockedUntil: new Date(0) },
			})
		}
		catch (error) {
			this.logger.warn('Expiry sweep lease release failed; it will expire naturally', LOG_CONTEXT, {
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
			this.logger.error('Expiry sweep cycle failed', LOG_CONTEXT, {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
}
