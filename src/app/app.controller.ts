import { Controller, Get } from '@nestjs/common'

import { HEALTH_OK, type HealthResponse } from '@/types'

/**
 * Root-level liveness stub. Plan 003 replaces this with the ops module.
 */
@Controller()
export class HealthController {
	@Get('healthz')
	health(): HealthResponse {
		return { ok: HEALTH_OK }
	}
}
