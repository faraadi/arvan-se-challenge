import { Test } from '@nestjs/testing'
import { describe, expect, it, vi } from 'vitest'

import { encodeCursor } from '@/lib/utils/cursor'
import { serialize } from '@/lib/utils/serialize'
import { AppException } from '@/lib/utils/app.exception'
import { CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { throttlingConfig } from '@/configs/throttling.config'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { CreateRequestDto } from '@/app/requests/dto/create-request.dto'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { PaginateRequestDto } from '@/app/requests/dto/paginate-request.dto'
import { RequestResponseDto } from '@/app/requests/dto/request-response.dto'
import { EnvelopeValidationPipe } from '@/lib/pipes/envelope-validation.pipe'
import { RequestsController } from '@/app/requests/controllers/requests.controller'
import { RequestEventResponseDto } from '@/app/requests/dto/request-event-response.dto'

import type { Mock } from 'vitest'
import type { Response } from 'express'
import type { ArgumentMetadata } from '@nestjs/common'
import type { CustomerIdentity } from '@/lib/guards/auth.guard'
import type {
	RequestEventView,
	RequestFilters,
	RequestListPagination,
	RequestListResult,
	RequestView,
	SubmitInput,
	SubmitResult,
} from '@/app/requests/types/requests.types'

interface RequestsServiceMock {
	submit: Mock<(customerId: string, input: SubmitInput) => Promise<SubmitResult>>
	get: Mock<(customerId: string, id: string) => Promise<RequestView>>
	list: Mock<(
		customerId: string,
		filters: RequestFilters,
		pagination: RequestListPagination,
	) => Promise<RequestListResult>>
	events: Mock<(customerId: string, id: string) => Promise<RequestEventView[]>>
	confirm: Mock<(customerId: string, id: string) => Promise<RequestView>>
	cancel: Mock<(customerId: string, id: string) => Promise<RequestView>>
}

/** Same key the ops module's `skipUnlessDeclared` reads — contract by metadata. */
const THROTTLER_LIMIT = 'THROTTLER:LIMIT'

const CUSTOMER: CustomerIdentity = { id: 'customer-alice' }

const QUERY_META: ArgumentMetadata = {
	metatype: PaginateRequestDto,
	type: 'query',
	data: undefined,
}

/** A view exactly as the service returns it — bigint and Date types intact. */
function view(overrides: Partial<RequestView> = {}): RequestView {
	return {
		id: 'request-1',
		status: 'RESERVED',
		productSku: 'vm-s',
		regionCode: 'tehran',
		quantity: 2n,
		expiry: new Date('2026-12-01T12:00:00.000Z'),
		reasonCode: null,
		createdAt: new Date('2026-12-01T10:00:00.000Z'),
		updatedAt: new Date('2026-12-01T10:00:00.000Z'),
		...overrides,
	}
}

function event(overrides: Partial<RequestEventView> = {}): RequestEventView {
	return {
		id: 'event-1',
		fromStatus: null,
		toStatus: 'RESERVED',
		actor: 'SYSTEM',
		reason: null,
		occurredAt: new Date('2026-12-01T10:00:00.000Z'),
		...overrides,
	}
}

/** A real DTO instance, exactly what the per-param ValidationPipe hands over. */
function createBody(overrides: Partial<CreateRequestDto> = {}): CreateRequestDto {
	const dto = new CreateRequestDto()
	dto.productSku = 'vm-s'
	dto.regionCode = 'tehran'
	dto.quantity = 2

	return Object.assign(dto, overrides)
}

function paginate(overrides: Partial<PaginateRequestDto> = {}): PaginateRequestDto {
	const query = new PaginateRequestDto()

	return Object.assign(query, overrides)
}

/** A passthrough response stub, exactly what `@Res({ passthrough: true })` injects. */
type PassthroughResponse = Omit<Response, 'status'> & {
	status: Mock<(status: number) => Response>
}

function stubResponse(): PassthroughResponse {
	return { status: vi.fn() } as unknown as PassthroughResponse
}

async function createController(): Promise<{
	controller: RequestsController
	requests: RequestsServiceMock
}> {
	const requests: RequestsServiceMock = {
		submit: vi.fn(),
		get: vi.fn(),
		list: vi.fn(),
		events: vi.fn(),
		confirm: vi.fn(),
		cancel: vi.fn(),
	}

	const moduleRef = await Test.createTestingModule({
		controllers: [RequestsController],
		providers: [
			{ provide: RequestsService, useValue: requests },
			// The controller declares @UseGuards(AuthGuard); Nest instantiates the
			// guard class at module init, so its dependencies must resolve here.
			{ provide: CUSTOMER_RESOLVER, useValue: { resolveByApiKeyHash: vi.fn() } },
			{ provide: MetricsService, useValue: { recordGuardRejection: vi.fn() } },
		],
	}).compile()

	return { controller: moduleRef.get(RequestsController), requests }
}

describe('RequestsController — POST /v1/requests', () => {
	it('maps a first creation through the response DTO with 201, BigInt and TTL reaching the service', async () => {
		const { controller, requests } = await createController()
		requests.submit.mockResolvedValue({ request: view(), replayed: false })
		const response = stubResponse()

		const data = await controller.submit(
			CUSTOMER,
			'key-1',
			createBody({ reservationTtlSeconds: 30 }),
			response,
		)

		expect(requests.submit).toHaveBeenCalledWith('customer-alice', {
			productSku: 'vm-s',
			regionCode: 'tehran',
			quantity: 2n,
			reservationTtlSeconds: 30,
			idempotencyKey: 'key-1',
		})
		expect(response.status).toHaveBeenCalledWith(201)
		expect(data).toEqual({
			id: 'request-1',
			status: 'RESERVED',
			productSku: 'vm-s',
			regionCode: 'tehran',
			quantity: 2,
			expiry: '2026-12-01T12:00:00.000Z',
			reasonCode: null,
			createdAt: '2026-12-01T10:00:00.000Z',
			updatedAt: '2026-12-01T10:00:00.000Z',
		})
		expect(data).toBeInstanceOf(RequestResponseDto)
		expect(typeof data.quantity).toBe('number')
	})

	it('answers a same-key replay with 200 and the original request', async () => {
		const { controller, requests } = await createController()
		requests.submit.mockResolvedValue({ request: view({ id: 'request-original' }), replayed: true })
		const response = stubResponse()

		const data = await controller.submit(CUSTOMER, 'key-1', createBody(), response)

		expect(response.status).toHaveBeenCalledWith(200)
		expect(data.id).toBe('request-original')
	})

	it('rejects a missing or empty Idempotency-Key with MISSING_IDEMPOTENCY_KEY', async () => {
		const { controller } = await createController()

		await expect(controller.submit(CUSTOMER, undefined, createBody(), stubResponse()))
			.rejects.toMatchObject({ code: 'MISSING_IDEMPOTENCY_KEY' })

		await expect(controller.submit(CUSTOMER, '', createBody(), stubResponse()))
			.rejects.toMatchObject({ code: 'MISSING_IDEMPOTENCY_KEY' })
	})

	it('maps a below-minimum quantity to the dedicated boundary code before the service runs', async () => {
		const { controller, requests } = await createController()

		await expect(controller.submit(CUSTOMER, 'key-1', createBody({ quantity: 0 }), stubResponse()))
			.rejects.toMatchObject({ code: 'QUANTITY_BELOW_MINIMUM' })
		expect(requests.submit).not.toHaveBeenCalled()
	})

	it('rejects a non-positive TTL with INVALID_BODY before the service runs', async () => {
		const { controller, requests } = await createController()

		await expect(controller.submit(
			CUSTOMER,
			'key-1',
			createBody({ reservationTtlSeconds: 0 }),
			stubResponse(),
		)).rejects.toMatchObject({ code: 'INVALID_BODY' })
		expect(requests.submit).not.toHaveBeenCalled()
	})

	it('propagates a service-thrown AppException unchanged', async () => {
		const { controller, requests } = await createController()
		requests.submit.mockRejectedValue(new AppException('IDEMPOTENCY_CONFLICT'))

		await expect(controller.submit(CUSTOMER, 'key-1', createBody(), stubResponse()))
			.rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
	})
})

describe('RequestsController — GET /v1/requests', () => {
	it('defaults to offset mode with limit 50 and meta exactly { limit, offset, total }', async () => {
		const { controller, requests } = await createController()
		requests.list.mockResolvedValue({
			items: [view()],
			page: { mode: 'offset', limit: 50, offset: 0, total: 7 },
		})

		const result = await controller.list(CUSTOMER, paginate())

		expect(requests.list).toHaveBeenCalledWith('customer-alice', {
			status: undefined,
			productSku: undefined,
			since: undefined,
		}, { mode: 'offset', offset: 0, limit: 50 })
		expect(Object.keys(result.meta).sort((a, b) => a.localeCompare(b))).toEqual(['limit', 'offset', 'total'])
		expect(result.meta).toEqual({ limit: 50, offset: 0, total: 7 })
		expect(result.data[0]).toBeInstanceOf(RequestResponseDto)
	})

	it('reports the requested offset page with its exact three meta keys', async () => {
		const { controller, requests } = await createController()
		requests.list.mockResolvedValue({
			items: [],
			page: { mode: 'offset', limit: 5, offset: 10, total: 42 },
		})

		const result = await controller.list(CUSTOMER, paginate({ limit: 5, offset: 10 }))

		expect(requests.list).toHaveBeenCalledWith('customer-alice', expect.anything(), {
			mode: 'offset',
			offset: 10,
			limit: 5,
		})
		expect(Object.keys(result.meta).sort((a, b) => a.localeCompare(b))).toEqual(['limit', 'offset', 'total'])
		expect(result.meta).toEqual({ limit: 5, offset: 10, total: 42 })
	})

	it('uses cursor mode when cursor is present and decodes the anchor for the service', async () => {
		const { controller, requests } = await createController()
		requests.list.mockResolvedValue({
			items: [view()],
			page: { mode: 'cursor', nextCursor: 'next-anchor', hasMore: false },
		})

		const cursor = encodeCursor({
			createdAt: new Date('2026-12-01T10:00:00.000Z'),
			id: 'request-1',
		})
		const result = await controller.list(CUSTOMER, paginate({ cursor }))

		expect(requests.list).toHaveBeenCalledWith('customer-alice', expect.anything(), {
			mode: 'cursor',
			cursor: { createdAt: new Date('2026-12-01T10:00:00.000Z'), id: 'request-1' },
			limit: 50,
		})
		expect(Object.keys(result.meta).sort((a, b) => a.localeCompare(b))).toEqual(['hasMore', 'nextCursor'])
		expect(result.meta).toEqual({ nextCursor: 'next-anchor', hasMore: false })
	})

	it('uses cursor mode for since alone and hands the filter a Date', async () => {
		const { controller, requests } = await createController()
		requests.list.mockResolvedValue({
			items: [],
			page: { mode: 'cursor', nextCursor: null, hasMore: false },
		})

		await controller.list(CUSTOMER, paginate({ since: '2026-12-01T09:00:00.000Z' }))

		expect(requests.list).toHaveBeenCalledWith('customer-alice', {
			status: undefined,
			productSku: undefined,
			since: new Date('2026-12-01T09:00:00.000Z'),
		}, { mode: 'cursor', cursor: undefined, limit: 50 })
	})

	it('carries status and productSku filters through to the service', async () => {
		const { controller, requests } = await createController()
		requests.list.mockResolvedValue({
			items: [],
			page: { mode: 'offset', limit: 50, offset: 0, total: 0 },
		})

		await controller.list(CUSTOMER, paginate({ status: 'REJECTED', productSku: 'vm-m' }))

		expect(requests.list).toHaveBeenCalledWith('customer-alice', {
			status: 'REJECTED',
			productSku: 'vm-m',
			since: undefined,
		}, { mode: 'offset', offset: 0, limit: 50 })
	})

	it('rejects mixing cursor with offset with INVALID_QUERY', async () => {
		const { controller, requests } = await createController()

		await expect(controller.list(CUSTOMER, paginate({ cursor: 'abc', offset: 2 })))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })
		expect(requests.list).not.toHaveBeenCalled()
	})

	it('rejects since together with offset with INVALID_QUERY', async () => {
		const { controller, requests } = await createController()

		await expect(controller.list(CUSTOMER, paginate({ since: '2026-12-01T09:00:00.000Z', offset: 2 })))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })
		expect(requests.list).not.toHaveBeenCalled()
	})

	it('rejects a malformed cursor with INVALID_QUERY before the service runs', async () => {
		const { controller, requests } = await createController()

		await expect(controller.list(CUSTOMER, paginate({ cursor: 'not a cursor' })))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })
		expect(requests.list).not.toHaveBeenCalled()
	})

	/** The single validation boundary — exactly what the global pipe runs. */
	const queryPipe = new EnvelopeValidationPipe()

	it('transforms the query through the whitelist, coercing present numbers only', async () => {
		const query: unknown = await queryPipe.transform(
			{
				cursor: 'abc',
				since: '2026-12-01T09:00:00.000Z',
				limit: '3',
				status: 'RESERVED',
				productSku: 'vm-s',
				extra: 'x',
			},
			QUERY_META,
		)

		expect(query).toEqual({
			cursor: 'abc',
			since: '2026-12-01T09:00:00.000Z',
			limit: 3,
			status: 'RESERVED',
			productSku: 'vm-s',
		})
		expect(query).toBeInstanceOf(PaginateRequestDto)
		expect(query).not.toHaveProperty('extra')
		expect((query as PaginateRequestDto).offset).toBeUndefined()
	})

	it('maps query failures to INVALID_QUERY through the boundary', async () => {
		await expect(queryPipe.transform({ status: 'NOT_A_STATUS' }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform({ limit: '201' }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform({ limit: '0' }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform({ offset: '-1' }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform({ since: 'tomorrow' }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })

		await expect(queryPipe.transform({ cursor: 42 }, QUERY_META))
			.rejects.toMatchObject({ code: 'INVALID_QUERY' })
	})

	it('stays stable when a second pipe pass sees the first pipe\'s instance', async () => {
		// Interceptor/guard chains can re-run pipes over the same param; the
		// second pass receives the first pass's instance, where the unset
		// fields exist as own properties holding `undefined`. The guards in
		// the transforms must keep them undefined (never NaN).
		const once: unknown = await new EnvelopeValidationPipe().transform({ limit: '3' }, QUERY_META)
		const twice: unknown = await queryPipe.transform(once, QUERY_META)

		expect(twice).toEqual({ limit: 3 })
		expect((twice as PaginateRequestDto).offset).toBeUndefined()
		expect((twice as PaginateRequestDto).cursor).toBeUndefined()
	})
})

describe('RequestsController — get, events, confirm, cancel', () => {
	it('serves one request: bigint quantity to number, RFC 3339 dates, nulls preserved', async () => {
		const { controller, requests } = await createController()
		requests.get.mockResolvedValue(view())

		const data = await controller.get(CUSTOMER, 'request-1')

		expect(requests.get).toHaveBeenCalledWith('customer-alice', 'request-1')
		expect(data.quantity).toBe(2)
		expect(typeof data.quantity).toBe('number')
		expect(data.expiry).toBe('2026-12-01T12:00:00.000Z')
		expect(data.reasonCode).toBeNull()
		expect(data.createdAt).toBe('2026-12-01T10:00:00.000Z')
	})

	it('serves a rejected request with a null expiry unchanged', async () => {
		const { controller, requests } = await createController()
		requests.get.mockResolvedValue(view({
			status: 'REJECTED',
			expiry: null,
			reasonCode: 'NO_QUOTA_ROW',
		}))

		const data = await controller.get(CUSTOMER, 'request-1')

		expect(data.status).toBe('REJECTED')
		expect(data.expiry).toBeNull()
		expect(data.reasonCode).toBe('NO_QUOTA_ROW')
	})

	it('lets a foreign or unknown id surface as the service-thrown NOT_FOUND', async () => {
		const { controller, requests } = await createController()
		requests.get.mockRejectedValue(new AppException('NOT_FOUND'))

		await expect(controller.get(CUSTOMER, 'foreign-id')).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
	})

	it('serializes the event timeline with its exact field set and nulls preserved', async () => {
		const { controller, requests } = await createController()
		requests.events.mockResolvedValue([
			event(),
			event({
				id: 'event-2',
				fromStatus: 'RESERVED',
				toStatus: 'CONFIRMED',
				actor: 'CUSTOMER',
				reason: null,
				occurredAt: new Date('2026-12-01T11:00:00.000Z'),
			}),
		])

		const rows = await controller.events(CUSTOMER, 'request-1')

		expect(requests.events).toHaveBeenCalledWith('customer-alice', 'request-1')
		expect(rows).toHaveLength(2)
		for (const row of rows) {
			expect(Object.keys(row).sort((a, b) => a.localeCompare(b))).toEqual([
				'actor',
				'fromStatus',
				'id',
				'occurredAt',
				'reason',
				'toStatus',
			])
			expect(row).toBeInstanceOf(RequestEventResponseDto)
		}
		expect(rows[0]).toEqual({
			id: 'event-1',
			fromStatus: null,
			toStatus: 'RESERVED',
			actor: 'SYSTEM',
			reason: null,
			occurredAt: '2026-12-01T10:00:00.000Z',
		})
		expect(rows[1]?.occurredAt).toBe('2026-12-01T11:00:00.000Z')
	})

	it('propagates an event-timeline NOT_FOUND unchanged', async () => {
		const { controller, requests } = await createController()
		requests.events.mockRejectedValue(new AppException('NOT_FOUND'))

		await expect(controller.events(CUSTOMER, 'foreign-id')).rejects.toMatchObject({
			code: 'NOT_FOUND',
		})
	})

	it('confirms through the response DTO and lets terminal conflicts propagate', async () => {
		const { controller, requests } = await createController()
		requests.confirm.mockResolvedValue(view({ status: 'CONFIRMED' }))

		const data = await controller.confirm(CUSTOMER, 'request-1')

		expect(requests.confirm).toHaveBeenCalledWith('customer-alice', 'request-1')
		expect(data.status).toBe('CONFIRMED')
		expect(data.quantity).toBe(2)

		requests.confirm.mockRejectedValue(
			new AppException('TERMINAL_STATE_CONFLICT', { data: { status: 'CONFIRMED' } }),
		)

		await expect(controller.confirm(CUSTOMER, 'request-1')).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'CONFIRMED' },
		})
	})

	it('cancels through the response DTO and lets terminal conflicts propagate', async () => {
		const { controller, requests } = await createController()
		requests.cancel.mockResolvedValue(view({ status: 'CANCELLED', expiry: null }))

		const data = await controller.cancel(CUSTOMER, 'request-1')

		expect(requests.cancel).toHaveBeenCalledWith('customer-alice', 'request-1')
		expect(data.status).toBe('CANCELLED')
		expect(data.expiry).toBeNull()

		requests.cancel.mockRejectedValue(
			new AppException('TERMINAL_STATE_CONFLICT', { data: { status: 'EXPIRED' } }),
		)

		await expect(controller.cancel(CUSTOMER, 'request-1')).rejects.toMatchObject({
			code: 'TERMINAL_STATE_CONFLICT',
			data: { status: 'EXPIRED' },
		})
	})

	it('keeps only @Expose fields on the response DTOs when serialized directly', () => {
		const [row] = serialize(RequestResponseDto, [{
			...view({ quantity: 3n }),
			customerId: 'must-not-leak',
			productId: 'must-not-leak',
			regionId: 'must-not-leak',
			payloadHash: 'must-not-leak',
			idempotencyKey: 'must-not-leak',
		}])
		const [timeline] = serialize(RequestEventResponseDto, [{
			...event(),
			requestId: 'must-not-leak',
		}])

		expect(Object.keys(row!).sort((a, b) => a.localeCompare(b))).toEqual([
			'createdAt',
			'expiry',
			'id',
			'productSku',
			'quantity',
			'reasonCode',
			'regionCode',
			'status',
			'updatedAt',
		])
		expect(row).not.toHaveProperty('customerId')
		expect(row?.quantity).toBe(3)
		expect(timeline).not.toHaveProperty('requestId')
	})
})

describe('RequestsController — throttler buckets', () => {
	it('declares the submit bucket from the shared config on the three POST routes', () => {
		// The decorator evaluates `throttlingConfig()` at import — the limit
		// must come from the config, never hardcoded, or `skipUnlessDeclared`
		// in the ops module would gate the route on a different number. On a
		// method the decorator stores the metadata on the handler function
		// itself — the same object `context.getHandler()` yields.
		for (const method of ['submit', 'confirm', 'cancel'] as const) {
			// `Reflect.get` instead of a direct `prototype[method]` member access:
			// the metadata lives on the handler function object itself, and the
			// indirection keeps the unbound-method rule out of test code.
			const handler: object = Reflect.get(RequestsController.prototype, method)
			const limit: unknown = Reflect.getMetadata(
				`${THROTTLER_LIMIT}submit`,
				handler,
			)

			expect(limit).toBe(throttlingConfig().submitPerMin)
		}
	})
})
