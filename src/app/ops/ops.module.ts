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

import { extractBearerToken } from '@/lib/guards/auth.utils'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { MetricsModule } from '@/lib/modules/metrics/metrics.module'
import { OpsController } from '@/app/ops/controllers/ops.controller'
import { OpsThrottlerGuard } from '@/app/ops/guards/ops-throttler.guard'
import { THROTTLE_BUCKET } from '@/app/ops/decorators/throttle-bucket.decorator'

const THROTTLE_TTL_MS = 60_000

/** In-memory bucket key: the SHA-256 of the presented Bearer token, or `req.ip` when no token is present. */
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

/** Throttler v6 stores each named bucket's limit at `THROTTLER:LIMIT<name>` on the handler or controller; the marker below gates that. */
function skipUnlessDeclared(name: string): ThrottlerSkipIfFunction {
	return (context: ExecutionContext): boolean => {
		// The route's `@ThrottleBucket(name)` marker is the only declaration;
		// the limit lives in this module's bucket options.
		return Reflect.getMetadata(THROTTLE_BUCKET, context.getHandler()) !== name
			&& Reflect.getMetadata(THROTTLE_BUCKET, context.getClass()) !== name
	}
}

function buildThrottlerOptions(configService: ConfigService): ThrottlerModuleOptions {
	return [
		{
			name: 'default',
			limit: configService.getOrThrow<number>('throttling.globalPerMin'),
			ttl: THROTTLE_TTL_MS,
			getTracker,
		},
		{
			name: 'submit',
			limit: configService.getOrThrow<number>('throttling.submitPerMin'),
			ttl: THROTTLE_TTL_MS,
			skipIf: skipUnlessDeclared('submit'),
			getTracker,
		},
		{
			name: 'capacityView',
			limit: configService.getOrThrow<number>('throttling.capacityViewPerMin'),
			ttl: THROTTLE_TTL_MS,
			skipIf: skipUnlessDeclared('capacityView'),
			getTracker,
		},
	]
}

/** Ops surface: liveness, readiness, Prometheus metrics, plus the global throttler guard. */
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
