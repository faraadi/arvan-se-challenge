import { PrismaClient } from '@prisma/client'
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'

/**
 * The application's Prisma client. Connection is attempted on module init; a
 * failure is logged but not rethrown so liveness stays up — `/readyz` owns the
 * database verdict (plan 003 ledger ruling).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(PrismaService.name)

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
