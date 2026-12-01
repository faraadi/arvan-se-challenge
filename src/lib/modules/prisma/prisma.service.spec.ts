import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'
import { ConfigModule, ConfigService } from '@nestjs/config'

import { LoggerModule } from '@/lib/modules/logger/logger.module'
import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { LoggerService } from '@/lib/modules/logger/logger.service'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'

async function createService(): Promise<PrismaService> {
	const moduleRef = await Test.createTestingModule({
		providers: [
			PrismaService,
			{ provide: LoggerService, useValue: { error: vi.fn(), info: vi.fn(), log: vi.fn() } },
		],
	}).compile()

	return moduleRef.get(PrismaService)
}

describe('PrismaService', () => {
	it('connects on init and disconnects on destroy', async () => {
		const service = await createService()
		const connect = vi.spyOn(service, '$connect').mockResolvedValue(undefined)
		const disconnect = vi
			.spyOn(service, '$disconnect')
			.mockResolvedValue(undefined)

		await service.onModuleInit()
		await service.onModuleDestroy()

		expect(connect).toHaveBeenCalledTimes(1)
		expect(disconnect).toHaveBeenCalledTimes(1)
	})

	it('swallows a connect failure instead of rethrowing', async () => {
		const service = await createService()
		vi.spyOn(service, '$connect').mockRejectedValue(
			new Error('connection refused'),
		)

		await expect(service.onModuleInit()).resolves.toBeUndefined()
	})

	it('swallows a non-Error connect failure as well', async () => {
		const service = await createService()
		vi.spyOn(service, '$connect').mockRejectedValue('connection refused')

		await expect(service.onModuleInit()).resolves.toBeUndefined()
	})
})

describe('PrismaModule', () => {
	it('provides PrismaService', async () => {
		const moduleRef = await Test.createTestingModule({
			imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, LoggerModule],
		})
			.overrideProvider(ConfigService)
			.useValue({
				get: (key: string) => ({
					'logging.dir': 'logs',
					'logging.retentionDays': 1,
				})[key],
				getOrThrow: (key: string) => {
					if (key === 'logging.level') {
						return 'silent'
					}

					throw new Error(`unexpected config key: ${key}`)
				},
			})
			.compile()

		// Note: `instanceof PrismaService` is unreliable here — Prisma's client
		// constructor rewires its prototype — so assert on the class name.
		expect(moduleRef.get(PrismaService).constructor.name).toBe('PrismaService')
	})
})
