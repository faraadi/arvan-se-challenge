import request from 'supertest'
import { plainToInstance } from 'class-transformer'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { configureOpenApi } from '@/main'
import errorCatalog from '@/i18n/locales/en/error.json'
import { RequestResponseDto } from '@/app/requests/dto/request-response.dto'
import { CapacityResponseDto } from '@/app/capacity/dto/capacity-response.dto'
import { RegionResponseDto } from '@/app/catalog/regions/dto/region-response.dto'
import { ProductResponseDto } from '@/app/catalog/products/dto/product-response.dto'
import { RequestEventResponseDto } from '@/app/requests/dto/request-event-response.dto'

import { ensureDatabase } from '../integration/support/harness'

import { createApp, type E2eApp } from './support/app'

import type { Server } from 'node:http'
import type { OpenAPIObject } from '@nestjs/swagger'
import type { ClassConstructor } from 'class-transformer'

type JsonRecord = Record<string, unknown>

/** The tag vocabulary pinned by plan 007 phase 3 / docs/design/api.md. */
const TAG_SET: readonly string[] = [
	'Regions',
	'Products',
	'Capacity',
	'Requests',
	'Request Events',
]

/**
 * The endpoint table of docs/design/api.md, pinned as the exact spec surface:
 * every operation keyed `METHOD path` with its group tag and the response DTO
 * that must be the ONLY schema of its success responses (ADR 0021). `list`
 * marks the array endpoints. `POST /v1/requests` documents both success
 * statuses — first creation (201) and same-key replay (200).
 */
const OPERATIONS: Record<string, {
	tag: string
	dto: ClassConstructor<object>
	list: boolean
	successStatuses: string[]
}> = {
	'get /v1/regions': {
		tag: 'Regions',
		dto: RegionResponseDto,
		list: true,
		successStatuses: ['200'],
	},
	'get /v1/products': {
		tag: 'Products',
		dto: ProductResponseDto,
		list: true,
		successStatuses: ['200'],
	},
	'get /v1/capacity': {
		tag: 'Capacity',
		dto: CapacityResponseDto,
		list: false,
		successStatuses: ['200'],
	},
	'post /v1/requests': {
		tag: 'Requests',
		dto: RequestResponseDto,
		list: false,
		successStatuses: ['200', '201'],
	},
	'get /v1/requests': {
		tag: 'Requests',
		dto: RequestResponseDto,
		list: true,
		successStatuses: ['200'],
	},
	'get /v1/requests/{id}': {
		tag: 'Requests',
		dto: RequestResponseDto,
		list: false,
		successStatuses: ['200'],
	},
	'get /v1/requests/{id}/events': {
		tag: 'Request Events',
		dto: RequestEventResponseDto,
		list: true,
		successStatuses: ['200'],
	},
	'post /v1/requests/{id}/confirm': {
		tag: 'Requests',
		dto: RequestResponseDto,
		list: false,
		successStatuses: ['200'],
	},
	'post /v1/requests/{id}/cancel': {
		tag: 'Requests',
		dto: RequestResponseDto,
		list: false,
		successStatuses: ['200'],
	},
}

/**
 * The failure set pinned per docs/design/api.md's status map for the three
 * walkthrough endpoints: each documented non-200 status must carry EXACTLY
 * these machine codes as examples.
 */
const EXPECTED_FAILURES: Record<string, Record<string, string[]>> = {
	'post /v1/requests': {
		400: [
			'INVALID_BODY',
			'MISSING_IDEMPOTENCY_KEY',
			'QUANTITY_BELOW_MINIMUM',
			'UNKNOWN_PRODUCT',
		],
		401: ['UNAUTHORIZED'],
		409: ['IDEMPOTENCY_CONFLICT'],
		429: ['RATE_LIMITED'],
	},
	'get /v1/capacity': {
		400: ['INVALID_QUERY', 'UNKNOWN_REGION'],
		401: ['UNAUTHORIZED'],
		429: ['RATE_LIMITED'],
	},
	'get /v1/requests/{id}': {
		401: ['UNAUTHORIZED'],
		404: ['NOT_FOUND'],
	},
}

/** The en message catalog, keyed by machine code. */
const CATALOG = errorCatalog as Record<string, string>

/**
 * The ADR 0021 whitelist, derived mechanically: with
 * `excludeExtraneousValues`, transforming an empty source yields exactly the
 * `@Expose()`d keys — the same boundary the controllers use.
 */
function exposedFields(dto: ClassConstructor<object>): string[] {
	return Object.keys(plainToInstance(dto, {}, { excludeExtraneousValues: true })).sort(
		(a, b) => a.localeCompare(b),
	)
}

function sortedKeys(value: JsonRecord): string[] {
	return Object.keys(value).sort((a, b) => a.localeCompare(b))
}

/** `METHOD /path` → the operation object, with a readable failure. */
function operationOf(document: OpenAPIObject, key: string): JsonRecord {
	const [method, path] = key.split(' ') as ['get' | 'post', string]
	const item = document.paths[path] as JsonRecord | undefined
	const operation = item?.[method] as JsonRecord | undefined

	expect(operation, `missing operation ${key}`).toBeDefined()

	return operation!
}

/** The `application/json` content object of a documented response. */
function jsonResponseOf(operation: JsonRecord, status: string): JsonRecord {
	const responses = operation.responses as Record<string, JsonRecord> | undefined
	const response = responses?.[status]

	expect(response, `no ${status} response documented`).toBeDefined()

	const content = response?.content as Record<string, JsonRecord> | undefined
	const json = content?.['application/json']

	expect(json, `${status} response has no application/json content`).toBeDefined()

	return json!
}

/**
 * The ADR 0021 rule, end to end, for one success status: the response schema
 * is the response DTO (a bare `$ref`, an array of it for list endpoints) and
 * every example is a success envelope whose `data` carries EXACTLY the DTO's
 * `@Expose()` field set.
 */
function assertSuccessResponse(
	document: OpenAPIObject,
	key: string,
	config: { dto: ClassConstructor<object>, list: boolean },
	status: string,
): void {
	const operation = operationOf(document, key)
	const json = jsonResponseOf(operation, status)
	const ref = `#/components/schemas/${config.dto.name}`

	const schema = json.schema as {
		$ref?: string
		type?: string
		items?: { $ref?: string }
	} | undefined

	if (config.list) {
		expect(schema?.type, `${key} ${status} must be an array of the DTO`).toBe('array')
		expect(schema?.items?.$ref, `${key} ${status} items must $ref the DTO`).toBe(ref)
	}
	else {
		expect(schema?.$ref, `${key} ${status} must $ref the DTO`).toBe(ref)
	}

	const examples = json.examples as Record<string, { value?: JsonRecord }> | undefined

	expect(examples, `${key} ${status} must carry at least one example`).toBeDefined()

	for (const [name, example] of Object.entries(examples ?? {})) {
		const value = example.value

		expect(value?.ok, `${key} ${status} example ${name} must be a success envelope`).toBe(true)

		const data = value?.data
		const row = (
			config.list ? (data as JsonRecord[] | undefined)?.[0] : data
		) as JsonRecord | undefined

		expect(row, `${key} ${status} example ${name} must carry data`).toBeDefined()
		expect(sortedKeys(row!)).toEqual(exposedFields(config.dto))
	}
}

/**
 * Every documented non-200 response of one operation: envelope-shaped error
 * examples — `ok: false`, a non-empty human `message`, and the machine code —
 * whose message quotes the exact en catalog string for that code.
 */
function assertErrorExamples(operation: JsonRecord, key: string): void {
	const responses = (operation.responses ?? {}) as Record<string, JsonRecord>

	for (const [status, response] of Object.entries(responses)) {
		if (status === '200' || status === '201') {
			continue
		}

		const content = response.content as Record<string, JsonRecord> | undefined
		const json = content?.['application/json']
		const examples = json?.examples as Record<string, { value?: JsonRecord }> | undefined

		expect(
			examples && Object.keys(examples).length > 0,
			`${key} ${status} must carry at least one envelope-shaped example`,
		).toBe(true)

		for (const [name, example] of Object.entries(examples ?? {})) {
			const value: JsonRecord = example.value ?? {}

			expect(
				sortedKeys(value),
				`${key} ${status} example ${name} must be the error envelope`,
			).toEqual(['data', 'error', 'message', 'meta', 'ok'])
			expect(value.ok, `${key} ${status} example ${name} must have ok: false`).toBe(false)

			const message = value.message as string | undefined
			const code = value.error as string | undefined

			expect(typeof message, `${key} ${status} example ${name} needs a human message`).toBe('string')
			expect(message?.length, `${key} ${status} example ${name} message must be non-empty`).toBeGreaterThan(0)
			expect(typeof code, `${key} ${status} example ${name} needs a machine code`).toBe('string')
			expect(
				message,
				`${key} ${status} example ${name} must quote the en catalog string for ${code}`,
			).toBe(CATALOG[code!])
		}
	}
}

/**
 * Phase 3 of plan 007: the OpenAPI document is the wire-name contract
 * (docs/design/api.md, ADR 0015). Boots the real app through the e2e support
 * (importing `main.ts` is safe — the `require.main` guard keeps the module
 * side-effect free), renders the document through `configureOpenApi`, and
 * asserts the annotation discipline: the exact endpoint table, tags, docs,
 * response-DTO `$ref`s, envelope examples against the DTO whitelists, the
 * exact en catalog messages, and no ops probes in the document.
 */
describe('Phase 3 — the OpenAPI document', () => {
	let e2e: E2eApp
	let server: Server
	let spec: OpenAPIObject

	beforeAll(async () => {
		await ensureDatabase()
		e2e = await createApp()
		configureOpenApi(e2e.app)
		server = e2e.app.getHttpServer() as unknown as Server

		const response = await request(server).get('/docs-json').expect(200)
		spec = response.body as OpenAPIObject
	})

	afterAll(async () => {
		await e2e.close()
	})

	it('serves the Scalar UI at /docs and the raw document at /docs-json', async () => {
		const html = await request(server).get('/docs').expect(200)

		expect(html.text, 'the UI must be the Scalar API reference').toMatch(/@scalar\/api-reference/i)

		const json = await request(server).get('/docs-json').expect(200)

		const document = json.body as OpenAPIObject

		expect(document.openapi, 'the raw document must be OpenAPI').toMatch(/^3\./)
	})

	it('carries exactly the endpoint table of docs/design/api.md, all under /v1', () => {
		const paths = Object.keys(spec.paths).sort((a, b) => a.localeCompare(b))

		expect(paths).toEqual([
			'/v1/capacity',
			'/v1/products',
			'/v1/regions',
			'/v1/requests',
			'/v1/requests/{id}',
			'/v1/requests/{id}/cancel',
			'/v1/requests/{id}/confirm',
			'/v1/requests/{id}/events',
		])

		// The root-level ops probes (/healthz, /readyz, /metrics — ADR 0016)
		// are ops surface, not API contract: nothing outside /v1 may leak into
		// the document. Exact-equality above already proves it; asserted
		// explicitly so a regression names the rule.
		for (const path of paths) {
			expect(path, 'every documented path must carry the /v1 prefix').toMatch(/^\/v1\//)
		}

		for (const [path, item] of Object.entries(spec.paths)) {
			const methods = Object.keys(item as JsonRecord)
				.filter(key => ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(key))
				.sort((a, b) => a.localeCompare(b))
			const expected = Object.keys(OPERATIONS)
				.filter(key => key.endsWith(` ${path}`))
				.map(key => key.split(' ')[0]!)
				.sort((a, b) => a.localeCompare(b))

			expect(methods, `methods of ${path}`).toEqual(expected)
		}
	})

	it('documents every operation: pinned tag, summary, description, DTO-typed 200 with an envelope example', () => {
		for (const [key, config] of Object.entries(OPERATIONS)) {
			const operation = operationOf(spec, key)

			const tags = operation.tags as string[] | undefined

			expect(tags?.length, `${key} must be tagged`).toBeGreaterThan(0)
			expect(
				tags!.every(tag => TAG_SET.includes(tag)),
				`${key} tags must come from the pinned tag set`,
			).toBe(true)
			expect(tags, `${key} must carry the ${config.tag} tag`).toContain(config.tag)

			expect(typeof operation.summary, `${key} needs a summary`).toBe('string')
			expect((operation.summary as string).length, `${key} summary must be non-empty`).toBeGreaterThan(0)
			expect(typeof operation.description, `${key} needs a description`).toBe('string')
			expect((operation.description as string).length, `${key} description must be non-empty`).toBeGreaterThan(0)

			for (const status of config.successStatuses) {
				assertSuccessResponse(spec, key, config, status)
			}
		}
	})

	it('documents an envelope-shaped error example quoting the en catalog on every operation', () => {
		for (const key of Object.keys(OPERATIONS)) {
			const operation = operationOf(spec, key)
			const responses = (operation.responses ?? {}) as Record<string, JsonRecord>
			const errorStatuses = Object.keys(responses)
				.filter(status => status !== '200' && status !== '201')

			expect(
				errorStatuses.length,
				`${key} must document at least one non-200 response`,
			).toBeGreaterThan(0)

			assertErrorExamples(operation, key)
		}
	})

	it('pins the full failure set of the walkthrough endpoints per the api.md status map', () => {
		for (const [key, expected] of Object.entries(EXPECTED_FAILURES)) {
			const operation = operationOf(spec, key)

			for (const [status, codes] of Object.entries(expected)) {
				const json = jsonResponseOf(operation, status)
				const examples = json.examples as Record<string, { value?: JsonRecord }>

				const documented = Object.values(examples)
					.map(example => example.value?.error as string)
					.sort((a, b) => a.localeCompare(b))

				expect(documented, `${key} ${status} must document exactly the api.md codes`).toEqual(
					[...codes].sort((a, b) => a.localeCompare(b)),
				)
			}
		}
	})

	it('documents the terminal-state conflict with the current status in data', () => {
		const operation = operationOf(spec, 'post /v1/requests/{id}/confirm')
		const json = jsonResponseOf(operation, '409')
		const examples = json.examples as Record<string, { value?: JsonRecord }>

		const conflict = Object.values(examples).find(
			example => example.value?.error === 'TERMINAL_STATE_CONFLICT',
		)

		expect(conflict, 'confirm must document TERMINAL_STATE_CONFLICT').toBeDefined()
		expect(conflict!.value?.data).toEqual({ status: 'CONFIRMED' })
	})
})
