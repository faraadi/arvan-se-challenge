import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common'

import { PrismaService } from '@/lib/modules/prisma/prisma.service'
import { RawResponse } from '@/lib/decorators/raw-response.decorator'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'

interface LivenessResponse {
	status: 'ok'
}

interface ReadinessResponse {
	status: 'ok'
	database: 'up'
}

/**
 * * Ops endpoints. Liveness (`/healthz`) and readiness (`/readyz`, a `SELECT 1`
 * * round-trip against Postgres) live at the root, outside `/v1/` (ADR 0016);
 */
@Controller()
export class OpsController {
	constructor(
		private readonly prisma: PrismaService,
		private readonly metrics: MetricsService,
	) {}

	@Get('healthz')
	health(): LivenessResponse {
		return { status: 'ok' }
	}

	@Get('readyz')
	async ready(): Promise<ReadinessResponse> {
		try {
			await this.prisma.$queryRaw`SELECT 1`
		}
		catch (cause: unknown) {
			throw new ServiceUnavailableException('Database is not reachable', {
				cause,
			})
		}

		return { status: 'ok', database: 'up' }
	}

	@Get('metrics')
	@RawResponse()
	@Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
	expose(): Promise<string> {
		return this.metrics.getMetrics()
	}
}
