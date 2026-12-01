import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { serialize } from '@/lib/utils/serialize'
import { AppException } from '@/lib/utils/app.exception'
import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { RegionResponseDto } from '@/app/catalog/regions/dto/region-response.dto'
import { RegionsController } from '@/app/catalog/regions/controllers/regions.controller'

import type { Mock } from 'vitest'
import type { RegionView } from '@/app/catalog/regions/types/region.types'

interface RegionsServiceMock {
	listRegions: Mock<() => Promise<RegionView[]>>
}

const REGIONS: RegionView[] = [
	{ id: 'region-1', code: 'tehran', name: 'Tehran' },
	{ id: 'region-2', code: 'shiraz', name: 'Shiraz' },
]

async function createController(): Promise<{
	controller: RegionsController
	regions: RegionsServiceMock
}> {
	const regions: RegionsServiceMock = { listRegions: vi.fn() }

	const moduleRef = await Test.createTestingModule({
		controllers: [RegionsController],
		providers: [
			{ provide: RegionsService, useValue: regions },
			// The controller declares @UseGuards(AuthGuard); Nest instantiates the
			// guard class at module init, so its dependencies must resolve here.
			{ provide: CUSTOMER_RESOLVER, useValue: { resolveByApiKeyHash: vi.fn() } },
			{ provide: MetricsService, useValue: { recordGuardRejection: vi.fn() } },
		],
	}).compile()

	return { controller: moduleRef.get(RegionsController), regions }
}

describe('RegionsController', () => {
	it('maps service views through the response DTO', async () => {
		const { controller, regions } = await createController()
		regions.listRegions.mockResolvedValue(REGIONS)

		const result = await controller.list()

		expect(result).toEqual(REGIONS)
		// The whitelist holds on the wire: exactly the declared fields, no more.
		expect(result).toHaveLength(REGIONS.length)
		for (const region of result) {
			expect(Object.keys(region)).toEqual(['id', 'code', 'name'])
			expect(region).toBeInstanceOf(RegionResponseDto)
		}
	})

	it('drops fields the response DTO does not expose', () => {
		const result = serialize(RegionResponseDto, {
			id: 'region-1',
			code: 'tehran',
			name: 'Tehran',
			internalNote: 'must-not-leak',
		})

		expect(result).toEqual({ id: 'region-1', code: 'tehran', name: 'Tehran' })
		expect(result).not.toHaveProperty('internalNote')
	})

	it('propagates a service-thrown AppException unchanged', async () => {
		const { controller, regions } = await createController()
		regions.listRegions.mockRejectedValue(new AppException('UNKNOWN_REGION'))

		return expect(controller.list()).rejects.toMatchObject({ code: 'UNKNOWN_REGION' })
	})
})
