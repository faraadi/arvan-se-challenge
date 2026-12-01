import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { serialize } from '@/lib/utils/serialize'
import { AppException } from '@/lib/utils/app.exception'
import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { throttlingConfig } from '@/configs/throttling.config'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { CapacityService } from '@/app/capacity/providers/capacity.service'
import { CapacityController } from '@/app/capacity/controllers/capacity.controller'
import {
	CapacityProductResponseDto,
	CapacityResourceResponseDto,
} from '@/app/capacity/dto/capacity-response.dto'

import type { Mock } from 'vitest'
import type {
	CapacityProductView,
	CapacityResourceView,
	CapacityView,
} from '@/app/capacity/types/capacity.types'

interface CapacityServiceMock {
	availability: Mock<(regionCode: string) => Promise<CapacityView>>
}

/** Same key the ops module's `skipUnlessDeclared` reads — contract by metadata. */
const THROTTLER_LIMIT = 'THROTTLER:LIMIT'

const RESOURCE: CapacityResourceView = {
	resourceId: 'resource-cpu',
	code: 'cpu',
	name: 'CPU',
	baseUnit: 'millicore',
	total: 1_000_000n,
	reserved: 2_000n,
	allocated: 8_000n,
	available: 990_000n,
}

const PRODUCT: CapacityProductView = {
	productId: 'product-vm-s',
	sku: 'vm-s',
	name: 'VM Small',
	maxOrderableUnits: 495n,
}

const VIEW: CapacityView = {
	resources: [RESOURCE],
	products: [PRODUCT],
}

async function createController(): Promise<{
	controller: CapacityController
	capacity: CapacityServiceMock
}> {
	const capacity: CapacityServiceMock = { availability: vi.fn() }

	const moduleRef = await Test.createTestingModule({
		controllers: [CapacityController],
		providers: [
			{ provide: CapacityService, useValue: capacity },
			// The controller declares @UseGuards(AuthGuard); Nest instantiates the
			// guard class at module init, so its dependencies must resolve here.
			{ provide: CUSTOMER_RESOLVER, useValue: { resolveByApiKeyHash: vi.fn() } },
			{ provide: MetricsService, useValue: { recordGuardRejection: vi.fn() } },
		],
	}).compile()

	return { controller: moduleRef.get(CapacityController), capacity }
}

describe('CapacityController', () => {
	it('maps the advisory view through the response DTO, bigint counters to numbers', async () => {
		const { controller, capacity } = await createController()
		capacity.availability.mockResolvedValue(VIEW)

		const result = await controller.view('tehran')

		expect(result).toEqual({
			resources: [{
				resourceId: 'resource-cpu',
				code: 'cpu',
				name: 'CPU',
				baseUnit: 'millicore',
				total: 1_000_000,
				reserved: 2_000,
				allocated: 8_000,
				available: 990_000,
			}],
			products: [{
				productId: 'product-vm-s',
				sku: 'vm-s',
				name: 'VM Small',
				maxOrderableUnits: 495,
			}],
		})
		expect(result.resources[0]).toBeInstanceOf(CapacityResourceResponseDto)
		expect(result.products[0]).toBeInstanceOf(CapacityProductResponseDto)
		expect(typeof result.resources[0]?.available).toBe('number')
		expect(capacity.availability).toHaveBeenCalledWith('tehran')
	})

	it('drops fields the response DTO does not expose', () => {
		const [resource] = serialize(CapacityResourceResponseDto, [{
			...RESOURCE,
			regionId: 'must-not-leak',
		}])
		const [product] = serialize(CapacityProductResponseDto, [{
			...PRODUCT,
			maxPerRequest: 'must-not-leak',
		}])

		expect(resource).not.toHaveProperty('regionId')
		expect(product).not.toHaveProperty('maxPerRequest')
	})

	it('rejects a missing or empty region with INVALID_QUERY', async () => {
		const { controller } = await createController()

		await expect(controller.view(undefined)).rejects.toMatchObject({
			code: 'INVALID_QUERY',
		})
		await expect(controller.view('')).rejects.toMatchObject({ code: 'INVALID_QUERY' })
	})

	it('propagates a service-thrown AppException unchanged', async () => {
		const { controller, capacity } = await createController()
		capacity.availability.mockRejectedValue(new AppException('UNKNOWN_REGION'))

		await expect(controller.view('nowhere')).rejects.toMatchObject({
			code: 'UNKNOWN_REGION',
		})
	})

	it('declares the capacityView throttler bucket from the shared config', () => {
		// The decorator evaluates `throttlingConfig()` at import — the limit
		// must come from the config, never hardcoded, or `skipUnlessDeclared`
		// in the ops module would gate the route on a different number.
		const limit: unknown = Reflect.getMetadata(
			`${THROTTLER_LIMIT}capacityView`,
			CapacityController,
		)

		expect(limit).toBe(throttlingConfig().capacityViewPerMin)
	})
})
