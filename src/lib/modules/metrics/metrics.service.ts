import { Injectable } from '@nestjs/common'
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client'

export interface HttpRequestObservation {
	method: string
	route: string
	status: string | number
	durationSeconds: number
}

export type SweepCycleResult = 'run' | 'skipped'

/**
 * Per-instance Prometheus registry. Metric names are the contract that plans
 * 005/006 (domain counters) and the ops endpoints will increment/read, so keep
 * them stable. Labels are bounded (route template, never raw ids).
 */
@Injectable()
export class MetricsService {
	private readonly registry = new Registry()

	private readonly httpRequestsTotal = new Counter({
		name: 'http_requests_total',
		help: 'Total HTTP requests handled, labeled by method, route template, and status.',
		labelNames: ['method', 'route', 'status'],
		registers: [this.registry],
	})

	private readonly httpRequestDurationSeconds = new Histogram({
		name: 'http_request_duration_seconds',
		help: 'HTTP request duration in seconds, labeled by method, route template, and status.',
		labelNames: ['method', 'route', 'status'],
		registers: [this.registry],
	})

	private readonly requestTransitionsTotal = new Counter({
		name: 'request_transitions_total',
		help: 'Request lifecycle transitions, labeled by transition type.',
		labelNames: ['type'],
		registers: [this.registry],
	})

	private readonly guardRejectionsTotal = new Counter({
		name: 'guard_rejections_total',
		help: 'Guard rejections, labeled by reason code.',
		labelNames: ['code'],
		registers: [this.registry],
	})

	private readonly idempotentReplaysTotal = new Counter({
		name: 'idempotent_replays_total',
		help: 'Idempotent request replays served from the original outcome.',
		registers: [this.registry],
	})

	private readonly sweepCyclesTotal = new Counter({
		name: 'sweep_cycles_total',
		help: 'Expiry sweep cycles, labeled by result (run or skipped).',
		labelNames: ['result'],
		registers: [this.registry],
	})

	private readonly sweepExpiredTotal = new Counter({
		name: 'sweep_expired_total',
		help: 'Reserved requests expired by the sweep.',
		registers: [this.registry],
	})

	private readonly sweepNoopTotal = new Counter({
		name: 'sweep_noop_total',
		help: 'Sweep cycles that found nothing to expire.',
		registers: [this.registry],
	})

	private readonly sweepLastRunTimestampSeconds = new Gauge({
		name: 'sweep_last_run_timestamp_seconds',
		help: 'Unix timestamp (seconds) of the last completed sweep cycle.',
		registers: [this.registry],
	})

	private readonly reconciliationDrift = new Gauge({
		name: 'reconciliation_drift',
		help: 'Drift between maintained counters and source rows, labeled by check.',
		labelNames: ['check'],
		registers: [this.registry],
	})

	private readonly dbPoolConnections = new Gauge({
		name: 'db_pool_connections',
		help: 'Database pool connections, labeled by state.',
		labelNames: ['state'],
		registers: [this.registry],
	})

	constructor() {
		collectDefaultMetrics({ register: this.registry })
	}

	observeHttpRequest(observation: HttpRequestObservation): void {
		const labels = {
			method: observation.method,
			route: observation.route,
			status: String(observation.status),
		}

		this.httpRequestsTotal.inc(labels)
		this.httpRequestDurationSeconds.observe(labels, observation.durationSeconds)
	}

	recordTransition(type: string): void {
		this.requestTransitionsTotal.inc({ type })
	}

	recordGuardRejection(code: string): void {
		this.guardRejectionsTotal.inc({ code })
	}

	recordIdempotentReplay(): void {
		this.idempotentReplaysTotal.inc()
	}

	recordSweepCycle(result: SweepCycleResult): void {
		this.sweepCyclesTotal.inc({ result })
	}

	recordSweepExpired(count = 1): void {
		this.sweepExpiredTotal.inc(count)
	}

	recordSweepNoop(count = 1): void {
		this.sweepNoopTotal.inc(count)
	}

	/** Record the last sweep run; `timestamp` is epoch seconds (defaults to now). */
	markSweepRun(timestamp = Math.floor(Date.now() / 1000)): void {
		this.sweepLastRunTimestampSeconds.set(timestamp)
	}

	setDrift(check: string, value: number): void {
		this.reconciliationDrift.set({ check }, value)
	}

	setDbPoolConnections(state: string, value: number): void {
		this.dbPoolConnections.set({ state }, value)
	}

	get contentType(): string {
		return this.registry.contentType
	}

	getMetrics(): Promise<string> {
		return this.registry.metrics()
	}
}
