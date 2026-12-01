import { Module } from '@nestjs/common'
import { ScheduleModule } from '@nestjs/schedule'

import { RequestsModule } from '@/app/requests/requests.module'
import { ExpiryWorkerService } from '@/app/expiry-worker/providers/expiry-worker.service'

/**
 * The background expiry sweep. `ScheduleModule` supplies the registry the
 * service uses to own its interval; the `worker_lock` lease remains the
 * single-executor gate across instances (ADR 0014).
 */
@Module({
	imports: [ScheduleModule.forRoot(), RequestsModule],
	providers: [ExpiryWorkerService],
})
export class ExpiryWorkerModule {}
