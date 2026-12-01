import { Test } from '@nestjs/testing'
import { describe, expect, it } from 'vitest'

import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'

async function createService(): Promise<MetricsService> {
	const moduleRef = await Test.createTestingModule({
		providers: [MetricsService],
	}).compile()

	return moduleRef.get(MetricsService)
}

describe('MetricsService', () => {
	it('exposes the registered metric names and label values', async () => {
		const metrics = await createService()

		metrics.observeHttpRequest({
			method: 'GET',
			route: '/healthz',
			status: 200,
			durationSeconds: 0.1,
		})
		metrics.recordTransition('reserved')
		metrics.recordGuardRejection('UNAUTHORIZED')
		metrics.recordIdempotentReplay()
		metrics.recordSweepCycle('run')
		metrics.recordSweepCycle('skipped')
		metrics.recordSweepExpired()
		metrics.recordSweepNoop()
		metrics.markSweepRun(1_700_000_000)
		metrics.setDrift('capacity', 0)
		metrics.setDbPoolConnections('active', 3)

		const text = await metrics.getMetrics()

		expect(text).toContain('http_requests_total')
		expect(text).toContain('method="GET"')
		expect(text).toContain('route="/healthz"')
		expect(text).toContain('status="200"')
		expect(text).toContain('http_request_duration_seconds')
		expect(text).toContain('request_transitions_total')
		expect(text).toContain('type="reserved"')
		expect(text).toContain('guard_rejections_total')
		expect(text).toContain('code="UNAUTHORIZED"')
		expect(text).toContain('idempotent_replays_total')
		expect(text).toContain('sweep_cycles_total')
		expect(text).toContain('result="run"')
		expect(text).toContain('result="skipped"')
		expect(text).toContain('sweep_expired_total')
		expect(text).toContain('sweep_noop_total')
		expect(text).toContain('sweep_last_run_timestamp_seconds')
		expect(text).toContain('reconciliation_drift')
		expect(text).toContain('check="capacity"')
		expect(text).toContain('db_pool_connections')
		expect(text).toContain('state="active"')
	})

	it('supports count overrides for sweep counters', async () => {
		const metrics = await createService()

		metrics.recordSweepExpired(3)
		metrics.recordSweepNoop(2)

		const text = await metrics.getMetrics()
		expect(text).toContain('sweep_expired_total 3')
		expect(text).toContain('sweep_noop_total 2')
	})

	it('reports the Prometheus text content type', async () => {
		const metrics = await createService()

		expect(metrics.contentType).toContain('text/plain')
	})
})

describe('MetricsModule', () => {
	it('provides MetricsService', async () => {
		const moduleRef = await Test.createTestingModule({
			imports: [MetricsModule],
		}).compile()

		expect(moduleRef.get(MetricsService)).toBeInstanceOf(MetricsService)
		await moduleRef.close()
	})
})
