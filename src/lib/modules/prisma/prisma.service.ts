import { PrismaClient } from '@prisma/client'
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'

import { LoggerService } from '@/lib/modules/logger/logger.service'

/** The application's Prisma client. Connection is attempted on module init; a failure is logged, not rethrown — `/readyz` owns the verdict. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
	constructor(private readonly logger: LoggerService) {
		super()
	}

	async onModuleInit(): Promise<void> {
		try {
			await this.$connect()
		}
		catch (error: unknown) {
			const detail = error instanceof Error ? error.message : String(error)
			this.logger.error(`Failed to connect to the database: ${detail}`, PrismaService.name)
		}
	}

	async onModuleDestroy(): Promise<void> {
		await this.$disconnect()
	}
}
