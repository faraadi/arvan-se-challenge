import { createHash } from 'node:crypto'

import 'reflect-metadata'
import { APP_GUARD } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'
import { Module, type ExecutionContext } from '@nestjs/common'
import {
	ThrottlerModule,
	type ThrottlerGetTrackerFunction,
	type ThrottlerModuleOptions,
	type ThrottlerSkipIfFunction,
} from '@nestjs/throttler'

import { extractBearerToken } from '@/lib/guards/auth.guard'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { OpsController } from '@/app/ops/controllers/ops.controller'
import { OpsThrottlerGuard } from '@/app/ops/guards/ops-throttler.guard'

import type { ThrottlingConfig } from '@/configs/throttling.config'

const THROTTLER_LIMIT = 'THROTTLER:LIMIT'
const THROTTLE_TTL_MS = 60_000

/**
 * In-memory bucket key for a request: the SHA-256 of the presented Bearer
 * token, or `req.ip` when no token is present. The raw token is never stored
 * or logged — only its hash reaches the throttler storage.
 */
const getTracker: ThrottlerGetTrackerFunction = (req): string => {
	const { headers, ip } = req as {
		headers?: Record<string, unknown>
		ip?: unknown
	}
	const authorization = headers?.authorization
	const bearerToken = typeof authorization === 'string'
		? extractBearerToken(authorization)
		: null

	if (bearerToken !== null) {
		return createHash('sha256').update(bearerToken).digest('hex')
	}

	return typeof ip === 'string' ? ip : 'unknown'
}

/**
 * Throttler v6 stores each named bucket's limit at `THROTTLER:LIMIT<name>` on
 * the handler or controller (`@Throttle({ <name>: … })`). A named bucket is
 * skipped unless that metadata is present — otherwise the 30/min submit bucket
 * (and the 120/min capacity view) would apply to every route and break plan
 * 007's end-to-end journey.
 */
function skipUnlessDeclared(name: string): ThrottlerSkipIfFunction {
	return (context: ExecutionContext): boolean => {
		const key = THROTTLER_LIMIT + name
		const declared = Reflect.getMetadata(key, context.getHandler()) !== undefined
			|| Reflect.getMetadata(key, context.getClass()) !== undefined

		return !declared
	}
}

function buildThrottlerOptions(config: ConfigService): ThrottlerModuleOptions {
	const throttling = config.getOrThrow<ThrottlingConfig>('throttling')

	return [
		{
			name: 'default',
			limit: throttling.globalPerMin,
			ttl: THROTTLE_TTL_MS,
			getTracker,
		},
		{
			name: 'submit',
			limit: throttling.submitPerMin,
			ttl: THROTTLE_TTL_MS,
			skipIf: skipUnlessDeclared('submit'),
			getTracker,
		},
		{
			name: 'capacityView',
			limit: throttling.capacityViewPerMin,
			ttl: THROTTLE_TTL_MS,
			skipIf: skipUnlessDeclared('capacityView'),
			getTracker,
		},
	]
}

/**
 * Ops surface: liveness, readiness, and Prometheus metrics, plus the global
 * throttler. The guard is registered here (not globally in lib) and applies
 * the `default` bucket everywhere; the `submit` and `capacityView` buckets are
 * inert until plan 007 tags their routes with `@Throttle`.
 */
@Module({
	imports: [
		PrismaModule,
		MetricsModule,
		ThrottlerModule.forRootAsync({
			inject: [ConfigService],
			useFactory: buildThrottlerOptions,
		}),
	],
	controllers: [OpsController],
	providers: [{ provide: APP_GUARD, useClass: OpsThrottlerGuard }],
})
export class OpsModule {}
