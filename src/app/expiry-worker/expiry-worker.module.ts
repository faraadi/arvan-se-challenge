import { Module } from '@nestjs/common'
import { ScheduleModule } from '@nestjs/schedule'

import { RequestsModule } from '@/app/requests/requests.module'
import { ExpiryWorkerService } from '@/app/expiry-worker/providers/expiry-worker.service'

/**
 * The background expiry sweep. `ScheduleModule` supplies the registry; the
 * `worker_lock` lease is the single-executor gate across instances (ADR 0014).
 */
@Module({
	imports: [ScheduleModule.forRoot(), RequestsModule],
	providers: [ExpiryWorkerService],
})
export class ExpiryWorkerModule {}
