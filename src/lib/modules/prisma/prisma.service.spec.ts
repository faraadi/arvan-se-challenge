import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { PrismaModule } from '@/lib/modules/prisma/prisma.module'
import { PrismaService } from '@/lib/modules/prisma/prisma.service'

async function createService(): Promise<PrismaService> {
	const moduleRef = await Test.createTestingModule({
		providers: [PrismaService],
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
			imports: [PrismaModule],
		}).compile()

		// Note: `instanceof PrismaService` is unreliable here — Prisma's client
		// constructor rewires its prototype — so assert on the class name.
		expect(moduleRef.get(PrismaService).constructor.name).toBe('PrismaService')
	})
})
