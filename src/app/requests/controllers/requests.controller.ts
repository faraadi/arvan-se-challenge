import { Throttle } from '@nestjs/throttler'
import { RequestStatus } from '@prisma/client'
import {
	Body,
	Controller,
	Get,
	Headers,
	HttpCode,
	Param,
	Post,
	Query,
	Res,
	UseGuards,
} from '@nestjs/common'
import {
	ApiBadRequestResponse,
	ApiBody,
	ApiConflictResponse,
	ApiCreatedResponse,
	ApiHeaders,
	ApiNotFoundResponse,
	ApiOkResponse,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiTags,
	ApiTooManyRequestsResponse,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger'

import { withMeta } from '@/lib/utils/envelope'
import { serialize } from '@/lib/utils/serialize'
import { decodeCursor } from '@/lib/utils/cursor'
import { AuthGuard } from '@/lib/guards/auth.guard'
import { AppException } from '@/lib/utils/app.exception'
import { throttlingConfig } from '@/configs/throttling.config'
import { CreateRequestDto } from '@/app/requests/dto/create-request.dto'
import { RequestsService } from '@/app/requests/providers/requests.service'
import { PaginateRequestDto } from '@/app/requests/dto/paginate-request.dto'
import { RequestResponseDto } from '@/app/requests/dto/request-response.dto'
import { CurrentCustomer } from '@/lib/decorators/current-customer.decorator'
import { RequestEventResponseDto } from '@/app/requests/dto/request-event-response.dto'

import type { Response } from 'express'
import type { MetaResult } from '@/lib/utils/envelope'
import type { CustomerIdentity } from '@/lib/guards/auth.guard'
import type { RequestFilters, RequestListPagination } from '@/app/requests/types/requests.types'

/** `limit` default and ceiling per docs/design/api.md — shared by both modes. */
const DEFAULT_LIMIT = 50

/**
 * Realistic example rows for the OpenAPI annotations, in the seeded shapes:
 * a Reserved `vm-s` order in Tehran (quantity 2, TTL default 900 s) and a
 * persisted `NO_QUOTA_ROW` rejection. The confirmed/cancelled variants are
 * the same row at its post-transition status.
 */
const RESERVED_EXAMPLE = {
	id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	status: 'RESERVED',
	productSku: 'vm-s',
	regionCode: 'tehran',
	quantity: 2,
	expiry: '2026-12-01T09:45:00.000Z',
	reasonCode: null,
	createdAt: '2026-12-01T09:30:00.000Z',
	updatedAt: '2026-12-01T09:30:00.000Z',
}

const REJECTED_EXAMPLE = {
	id: '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a',
	status: 'REJECTED',
	productSku: 'vm-m',
	regionCode: 'tehran',
	quantity: 1,
	expiry: null,
	reasonCode: 'NO_QUOTA_ROW',
	createdAt: '2026-12-01T09:31:00.000Z',
	updatedAt: '2026-12-01T09:31:00.000Z',
}

const CONFIRMED_EXAMPLE = {
	...RESERVED_EXAMPLE,
	status: 'CONFIRMED',
	expiry: null,
	updatedAt: '2026-12-01T09:40:00.000Z',
}

const CANCELLED_EXAMPLE = {
	...RESERVED_EXAMPLE,
	status: 'CANCELLED',
	expiry: null,
	updatedAt: '2026-12-01T09:38:00.000Z',
}

/** Cursor-mode page anchor for a page ending at the rejected example row. */
const NEXT_CURSOR_EXAMPLE
	= 'MjAyNi0xMi0wMVQwOTozMTowMC4wMDBaLDFkMmUzZjRhLTViNmMtNGQ3ZS04ZjlhLTBiMWMyZDNlNGY1YQ'

/**
 * The boundary code set distinguishes a below-minimum quantity from every
 * other body violation (docs/design/api.md). Structural rules are enforced
 * by the global `EnvelopeValidationPipe` (body → `INVALID_BODY`, query →
 * `INVALID_QUERY`); the value rules below own the dedicated codes.
 */

/** Tags are set per method: the events timeline gets its own group. */
const AUTH_HEADER = {
	name: 'Authorization',
	required: true,
	description:
		'Stand-in identity: `Bearer <api-key>` — production identity must come '
		+ 'from a trusted authentication context.',
} as const

/**
 * `POST /v1/requests` and the request lifecycle (docs/design/api.md). Thin by
 * design (modules.md): the guard establishes identity, the service owns the
 * six gates, the transitions, and lazy expiry; this class owns the boundary —
 * headers, body/query validation, the dual pagination mode, and the wire
 * shape. Foreign or unknown ids surface as `404 NOT_FOUND` from the service,
 * never a 403 (ADR 0015).
 */
@UseGuards(AuthGuard)
@Controller('requests')
export class RequestsController {
	constructor(private readonly requests: RequestsService) {}

	@ApiOperation({
		summary: 'Submit a capacity request',
		description:
			'Creates a capacity request; the six allocation gates run here and the '
			+ 'outcome is persisted. First creation → **201** with the request in '
			+ '`data`: status `RESERVED` (with `expiry`) or `REJECTED` (with '
			+ '`reasonCode`) — both are persisted outcomes. Replaying the same key '
			+ 'with the same payload → **200** with the original request at its '
			+ 'current status; payload equality is evaluated over the effective '
			+ 'reservation terms (the TTL after clamping to the server default), '
			+ 'so an absent and an explicit default `reservationTtlSeconds` replay '
			+ 'identically. Same key with a different payload → **409** '
			+ '`IDEMPOTENCY_CONFLICT`. The advisory `GET /v1/capacity` view may be '
			+ 'stale — the authoritative check is the increment-then-verify inside '
			+ 'the submit transaction. Transient failures persist nothing, so the '
			+ 'same key is safe to reuse. Resubmitting the terms of an Expired '
			+ 'request is this call with a new key.',
	})
	@ApiHeaders([AUTH_HEADER, {
		name: 'Idempotency-Key',
		required: true,
		description:
			'Opaque replay key. Keys are retained indefinitely, so a replay works '
			+ 'at any time.',
	}])
	// Declared as an explicit schema (no swagger CLI plugin is configured, so
	// `type: CreateRequestDto` would render an empty body schema): the fields,
	// requiredness, and value rules mirror the DTO + controller exactly.
	@ApiBody({
		description:
			'The capacity request. `reservationTtlSeconds` may only shorten the '
			+ 'configured default (900 s); a value below 1 is a 400 '
			+ '`INVALID_BODY`, a `quantity` below 1 the dedicated 400 '
			+ '`QUANTITY_BELOW_MINIMUM`.',
		schema: {
			type: 'object',
			required: ['productSku', 'regionCode', 'quantity'],
			properties: {
				productSku: { type: 'string', example: 'vm-s' },
				regionCode: { type: 'string', example: 'tehran' },
				quantity: { type: 'integer', minimum: 1, example: 2 },
				reservationTtlSeconds: { type: 'integer', minimum: 1, example: 900 },
			},
		},
	})
	@ApiCreatedResponse({
		type: RequestResponseDto,
		description:
			'First creation — Reserved and Rejected are both persisted outcomes.',
		examples: {
			reserved: {
				summary: 'Capacity reserved, expiry set',
				value: { data: RESERVED_EXAMPLE, meta: {}, ok: true },
			},
			rejected: {
				summary: 'Persisted rejection — no quota row for the product',
				value: { data: REJECTED_EXAMPLE, meta: {}, ok: true },
			},
		},
	})
	@ApiOkResponse({
		type: RequestResponseDto,
		description:
			'Replay of the same key with the same payload — the original request, '
			+ 'nothing re-created.',
		examples: {
			replay: {
				summary: 'Same key + same payload replayed',
				value: { data: RESERVED_EXAMPLE, meta: {}, ok: true },
			},
		},
	})
	@ApiBadRequestResponse({
		description:
			'Boundary validation — no Request row is created and the key stays '
			+ 'untouched.',
		examples: {
			'invalid-body': {
				summary: 'Malformed or incomplete body',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request body is invalid.',
					error: 'INVALID_BODY',
				},
			},
			'missing-idempotency-key': {
				summary: 'The `Idempotency-Key` header is absent',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The Idempotency-Key header is required.',
					error: 'MISSING_IDEMPOTENCY_KEY',
				},
			},
			'quantity-below-minimum': {
				summary: 'A `quantity` below 1',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested quantity is below the minimum allowed.',
					error: 'QUANTITY_BELOW_MINIMUM',
				},
			},
			'unknown-product': {
				summary: 'A `productSku` outside the catalog',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested product does not exist.',
					error: 'UNKNOWN_PRODUCT',
				},
			},
		},
	})
	@ApiUnauthorizedResponse({
		description: 'The `Authorization` header is missing or the API key is unknown.',
		examples: {
			unauthorized: {
				summary: 'Missing or unknown API key',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request is not authorized.',
					error: 'UNAUTHORIZED',
				},
			},
		},
	})
	@ApiConflictResponse({
		description: 'Same idempotency key reused with a different payload.',
		examples: {
			'idempotency-conflict': {
				summary: 'Key reuse with a different payload',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The same idempotency key was reused with a different payload.',
					error: 'IDEMPOTENCY_CONFLICT',
				},
			},
		},
	})
	@ApiTooManyRequestsResponse({
		description:
			'The `submit` throttle bucket (per API key) is exhausted — back off '
			+ 'and retry after `Retry-After`.',
		examples: {
			'rate-limited': {
				summary: 'Too many submissions per minute',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'Too many requests; please slow down and retry.',
					error: 'RATE_LIMITED',
				},
			},
		},
	})
	@Post()
	// Declares the `submit` bucket so `skipUnlessDeclared('submit')` (ops
	// module) applies the submit limit to the POSTs of this controller only —
	// its reads stay on the global bucket. `throttlingConfig()` reads
	// `process.env` directly — the same source the ConfigService load factory
	// uses — and is called at decoration time because decorators evaluate at
	// import, before any ConfigService exists.
	@Throttle({
		submit: { limit: throttlingConfig().submitPerMin, ttl: 60_000 },
	})
	async submit(
		@CurrentCustomer() customer: CustomerIdentity,
		@Headers('Idempotency-Key') idempotencyKey: string | undefined,
		@Body() body: CreateRequestDto,
		@Res({ passthrough: true }) response: Response,
	): Promise<RequestResponseDto> {
		if (idempotencyKey === undefined || idempotencyKey === '') {
			throw new AppException('MISSING_IDEMPOTENCY_KEY')
		}

		// Positivity is a value rule, not a format rule: a `quantity` below 1
		// maps to the dedicated boundary code; a TTL below 1 is not a valid
		// override (no dedicated code exists for it) and stays `INVALID_BODY`.
		if (body.quantity < 1) {
			throw new AppException('QUANTITY_BELOW_MINIMUM')
		}

		if (body.reservationTtlSeconds !== undefined && body.reservationTtlSeconds < 1) {
			throw new AppException('INVALID_BODY')
		}

		const result = await this.requests.submit(customer.id, {
			productSku: body.productSku,
			regionCode: body.regionCode,
			quantity: BigInt(body.quantity),
			reservationTtlSeconds: body.reservationTtlSeconds,
			idempotencyKey,
		})

		// First creation → 201 (Reserved and Rejected are both persisted
		// outcomes); a same-key replay → 200 with the original request. The
		// passthrough response keeps the global envelope interceptor wrapping
		// the serialized body.
		response.status(result.replayed ? 200 : 201)

		return serialize(RequestResponseDto, result.request)
	}

	@ApiTags('Requests')
	@ApiOperation({
		summary: 'List the requests of the calling customer',
		description:
			'Returns the request history with shared `status` and `productSku` '
			+ 'filters. Pagination is picked by the consumer (ADR 0015): cursor '
			+ 'mode — `cursor` and/or `since`, `meta` carries `{ nextCursor, '
			+ 'hasMore }` — pages are anchored to the sort key of the last row, '
			+ 'stable under concurrent inserts, for pollers and automation; offset '
			+ 'mode — `offset`, `meta` carries `{ limit, offset, total }` — for '
			+ 'human-facing panels. Presenting both modes in one call fails with '
			+ '400 `INVALID_QUERY`. `limit` is shared: default 50, max 200.',
	})
	@ApiQuery({
		name: 'cursor',
		required: false,
		type: String,
		description:
			'Cursor mode: opaque keyset anchor of the last row (base64url of '
			+ '`createdAt,id`).',
		example: NEXT_CURSOR_EXAMPLE,
	})
	@ApiQuery({
		name: 'since',
		required: false,
		type: String,
		description:
			'Cursor mode: RFC 3339 lower bound — only requests created at or '
			+ 'after this instant.',
		example: '2026-12-01T09:00:00.000Z',
	})
	@ApiQuery({
		name: 'offset',
		required: false,
		type: Number,
		description:
			'Offset mode: rows to skip (≥ 0). Default 0. Mixing with `cursor` or '
			+ '`since` is a 400.',
		example: 0,
	})
	@ApiQuery({
		name: 'limit',
		required: false,
		type: Number,
		description: 'Shared page size (1–200). Default 50.',
		example: 50,
	})
	@ApiQuery({
		name: 'status',
		required: false,
		enum: Object.values(RequestStatus),
		description: 'Filter by a single request status.',
	})
	@ApiQuery({
		name: 'productSku',
		required: false,
		type: String,
		description: 'Filter by product SKU.',
		example: 'vm-s',
	})
	@ApiOkResponse({
		isArray: true,
		type: RequestResponseDto,
		description: 'One page of the request history, envelope-wrapped.',
		examples: {
			'cursor-page': {
				summary: 'Cursor-mode page (pollers)',
				value: {
					data: [RESERVED_EXAMPLE, REJECTED_EXAMPLE],
					meta: { nextCursor: NEXT_CURSOR_EXAMPLE, hasMore: false },
					ok: true,
				},
			},
		},
	})
	@ApiBadRequestResponse({
		description: 'Boundary validation — e.g. the two pagination modes mixed.',
		examples: {
			'mixed-pagination': {
				summary: '`cursor` and `offset` in one call',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The query parameters are invalid.',
					error: 'INVALID_QUERY',
				},
			},
		},
	})
	@ApiUnauthorizedResponse({
		description: 'The `Authorization` header is missing or the API key is unknown.',
		examples: {
			unauthorized: {
				summary: 'Missing or unknown API key',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request is not authorized.',
					error: 'UNAUTHORIZED',
				},
			},
		},
	})
	@Get()
	async list(
		@CurrentCustomer() customer: CustomerIdentity,
		@Query() query: PaginateRequestDto,
	): Promise<MetaResult<RequestResponseDto[]>> {
		// Mode selection is controller code, not pipe logic, so the pinned rule
		// is deterministic: cursor mode for pollers when `cursor` or `since` is
		// present, offset mode for panels — presenting both is a 400
		// (docs/design/api.md).
		const cursorMode = query.cursor !== undefined || query.since !== undefined

		if (cursorMode && query.offset !== undefined) {
			throw new AppException('INVALID_QUERY')
		}

		const limit = query.limit ?? DEFAULT_LIMIT
		const filters: RequestFilters = {
			status: query.status,
			productSku: query.productSku,
			since: query.since === undefined ? undefined : new Date(query.since),
		}

		// A malformed cursor is decoded here, in the boundary, and surfaces as
		// `INVALID_QUERY`; the service receives a structured anchor or none.
		const pagination: RequestListPagination = cursorMode
			? {
				mode: 'cursor',
				cursor: query.cursor === undefined ? undefined : decodeCursor(query.cursor),
				limit,
			}
			: { mode: 'offset', offset: query.offset ?? 0, limit }

		const result = await this.requests.list(customer.id, filters, pagination)
		const page = result.page

		// The service echoes the requested mode; the meta keys are pinned per
		// mode — cursor mode exactly `{ nextCursor, hasMore }`, offset mode
		// exactly `{ limit, offset, total }`.
		const meta = page.mode === 'cursor'
			? { nextCursor: page.nextCursor, hasMore: page.hasMore }
			: { limit: page.limit, offset: page.offset, total: page.total }

		return withMeta(serialize(RequestResponseDto, result.items), meta)
	}

	@ApiTags('Requests')
	@ApiOperation({
		summary: 'Fetch one request',
		description:
			'Returns a single request of the calling customer. A stale `RESERVED` '
			+ 'request is expired first (lazy expiry), so reads are deterministic. '
			+ 'Unknown and foreign ids are indistinguishable — both return 404 '
			+ '`NOT_FOUND`, never 403 — no existence leak through the API '
			+ '(ADR 0015).',
	})
	@ApiParam({
		name: 'id',
		required: true,
		type: String,
		description: 'Opaque request id (a uuid in the schema, never format-validated).',
		example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	})
	@ApiOkResponse({
		type: RequestResponseDto,
		description: 'The request, envelope-wrapped.',
		examples: {
			reserved: {
				summary: 'A Reserved request, expiry pending',
				value: { data: RESERVED_EXAMPLE, meta: {}, ok: true },
			},
		},
	})
	@ApiNotFoundResponse({
		description: 'Unknown id, or an id owned by another customer — no existence leak.',
		examples: {
			'not-found': {
				summary: 'Foreign or unknown id',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested resource was not found.',
					error: 'NOT_FOUND',
				},
			},
		},
	})
	@ApiUnauthorizedResponse({
		description: 'The `Authorization` header is missing or the API key is unknown.',
		examples: {
			unauthorized: {
				summary: 'Missing or unknown API key',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request is not authorized.',
					error: 'UNAUTHORIZED',
				},
			},
		},
	})
	@Get(':id')
	async get(
		@CurrentCustomer() customer: CustomerIdentity,
		// The id is opaque (a uuid string in the schema, never validated for
		// format): unknown and foreign ids are indistinguishable 404s from the
		// service, and lazy expiry runs there before the read.
		@Param('id') id: string,
	): Promise<RequestResponseDto> {
		return serialize(RequestResponseDto, await this.requests.get(customer.id, id))
	}

	@ApiTags('Request Events')
	@ApiOperation({
		summary: 'Read the event timeline of one request',
		description:
			'Returns the append-only timeline of a request owned by the calling '
			+ 'customer — one row per lifecycle transition, oldest first, with '
			+ 'the actor (`CUSTOMER` | `SYSTEM`) and the statuses before/after. '
			+ 'Foreign or unknown ids return 404 `NOT_FOUND` — no existence leak.',
	})
	@ApiParam({
		name: 'id',
		required: true,
		type: String,
		description: 'Opaque request id (a uuid in the schema, never format-validated).',
		example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	})
	@ApiOkResponse({
		isArray: true,
		type: RequestEventResponseDto,
		description: 'The event timeline, envelope-wrapped, oldest first.',
		examples: {
			'submit-then-confirm': {
				summary: 'Submit, then a customer confirm',
				value: {
					data: [
						{
							id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
							fromStatus: null,
							toStatus: 'RESERVED',
							actor: 'CUSTOMER',
							reason: null,
							occurredAt: '2026-12-01T09:30:00.000Z',
						},
						{
							id: '0b1c2d3e-4f5a-4b6c-9d7e-8f9a0b1c2d3e',
							fromStatus: 'RESERVED',
							toStatus: 'CONFIRMED',
							actor: 'CUSTOMER',
							reason: null,
							occurredAt: '2026-12-01T09:40:00.000Z',
						},
					],
					meta: {},
					ok: true,
				},
			},
		},
	})
	@ApiNotFoundResponse({
		description: 'Unknown id, or an id owned by another customer — no existence leak.',
		examples: {
			'not-found': {
				summary: 'Foreign or unknown id',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested resource was not found.',
					error: 'NOT_FOUND',
				},
			},
		},
	})
	@ApiUnauthorizedResponse({
		description: 'The `Authorization` header is missing or the API key is unknown.',
		examples: {
			unauthorized: {
				summary: 'Missing or unknown API key',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The request is not authorized.',
					error: 'UNAUTHORIZED',
				},
			},
		},
	})
	@Get(':id/events')
	async events(
		@CurrentCustomer() customer: CustomerIdentity,
		@Param('id') id: string,
	): Promise<RequestEventResponseDto[]> {
		return serialize(RequestEventResponseDto, await this.requests.events(customer.id, id))
	}

	@ApiTags('Requests')
	@ApiOperation({
		summary: 'Confirm a Reserved request',
		description:
			'Transitions `RESERVED` → `CONFIRMED` — the allocation completes. '
			+ 'Returns the updated request. A terminal-state conflict — including '
			+ 'repeats of the action that produced the terminal state — returns '
			+ '**409** `TERMINAL_STATE_CONFLICT` with the current status in '
			+ '`data`; there are no exceptions to this rule.',
	})
	@ApiHeaders([AUTH_HEADER])
	@ApiParam({
		name: 'id',
		required: true,
		type: String,
		description: 'Opaque request id (a uuid in the schema, never format-validated).',
		example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	})
	@ApiOkResponse({
		type: RequestResponseDto,
		description: 'The confirmed request, envelope-wrapped.',
		examples: {
			confirmed: {
				summary: 'Reserved → Confirmed',
				value: { data: CONFIRMED_EXAMPLE, meta: {}, ok: true },
			},
		},
	})
	@ApiConflictResponse({
		description:
			'The request is in a terminal state — the current status is carried '
			+ 'in `data`.',
		examples: {
			'terminal-state': {
				summary: 'The request was already confirmed',
				value: {
					data: { status: 'CONFIRMED' },
					meta: {},
					ok: false,
					message: 'The request is in a terminal state and cannot be changed.',
					error: 'TERMINAL_STATE_CONFLICT',
				},
			},
		},
	})
	@ApiNotFoundResponse({
		description: 'Unknown id, or an id owned by another customer — no existence leak.',
		examples: {
			'not-found': {
				summary: 'Foreign or unknown id',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested resource was not found.',
					error: 'NOT_FOUND',
				},
			},
		},
	})
	// Same `submit` bucket declaration as the POST above — the ops gate reads
	// this metadata. Successful actions are 200, never the POST-default 201
	// (docs/design/api.md status map — 201 is for first creation only).
	// Terminal conflicts stay service-thrown and reach the global filter
	// untouched: `409 TERMINAL_STATE_CONFLICT` with the current status in
	// `data`.
	@HttpCode(200)
	@Throttle({
		submit: { limit: throttlingConfig().submitPerMin, ttl: 60_000 },
	})
	@Post(':id/confirm')
	async confirm(
		@CurrentCustomer() customer: CustomerIdentity,
		@Param('id') id: string,
	): Promise<RequestResponseDto> {
		return serialize(RequestResponseDto, await this.requests.confirm(customer.id, id))
	}

	@ApiTags('Requests')
	@ApiOperation({
		summary: 'Cancel a Reserved request',
		description:
			'Transitions `RESERVED` → `CANCELLED` and releases the reservation '
			+ 'back to the pool. Returns the updated request. A terminal-state '
			+ 'conflict — including repeats of the action that produced the '
			+ 'terminal state — returns **409** `TERMINAL_STATE_CONFLICT` with '
			+ 'the current status in `data`; there are no exceptions to this rule.',
	})
	@ApiHeaders([AUTH_HEADER])
	@ApiParam({
		name: 'id',
		required: true,
		type: String,
		description: 'Opaque request id (a uuid in the schema, never format-validated).',
		example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
	})
	@ApiOkResponse({
		type: RequestResponseDto,
		description: 'The cancelled request, envelope-wrapped.',
		examples: {
			cancelled: {
				summary: 'Reserved → Cancelled',
				value: { data: CANCELLED_EXAMPLE, meta: {}, ok: true },
			},
		},
	})
	@ApiConflictResponse({
		description:
			'The request is in a terminal state — the current status is carried '
			+ 'in `data`.',
		examples: {
			'terminal-state': {
				summary: 'The request was already cancelled',
				value: {
					data: { status: 'CANCELLED' },
					meta: {},
					ok: false,
					message: 'The request is in a terminal state and cannot be changed.',
					error: 'TERMINAL_STATE_CONFLICT',
				},
			},
		},
	})
	@ApiNotFoundResponse({
		description: 'Unknown id, or an id owned by another customer — no existence leak.',
		examples: {
			'not-found': {
				summary: 'Foreign or unknown id',
				value: {
					data: null,
					meta: {},
					ok: false,
					message: 'The requested resource was not found.',
					error: 'NOT_FOUND',
				},
			},
		},
	})
	@HttpCode(200)
	@Throttle({
		submit: { limit: throttlingConfig().submitPerMin, ttl: 60_000 },
	})
	@Post(':id/cancel')
	async cancel(
		@CurrentCustomer() customer: CustomerIdentity,
		@Param('id') id: string,
	): Promise<RequestResponseDto> {
		return serialize(RequestResponseDto, await this.requests.cancel(customer.id, id))
	}
}
