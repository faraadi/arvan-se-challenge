import { createHash } from 'node:crypto'

import request from 'supertest'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
	Controller,
	Get,
	Injectable,
	UseGuards,
	type CanActivate,
	type ExecutionContext,
	type INestApplication,
} from '@nestjs/common'

import { extractBearerToken } from '@/lib/guards/auth.utils'
import { MetricsService } from '@/lib/modules/metrics/metrics.service'
import { AuthGuard, CUSTOMER_RESOLVER } from '@/lib/guards/auth.guard'
import { CurrentCustomer } from '@/lib/decorators/current-customer.decorator'

import type { Server } from 'node:http'
import type { AuthenticatedRequest } from '@/types/request.types'
import type { CustomerIdentity } from '@/lib/guards/types/auth.types'

interface GuardFixture {
	guard: AuthGuard
	metrics: { recordGuardRejection: ReturnType<typeof vi.fn> }
	resolver: { resolveByApiKeyHash: ReturnType<typeof vi.fn> }
	context: ExecutionContext
	request: AuthenticatedRequest
}

async function createGuard(authorization: string | undefined): Promise<GuardFixture> {
	const metrics = { recordGuardRejection: vi.fn() }
	const resolver = { resolveByApiKeyHash: vi.fn() }
	const request = {
		header(name: string): string | undefined {
			return name.toLowerCase() === 'authorization' ? authorization : undefined
		},
	} as unknown as AuthenticatedRequest

	const context = {
		switchToHttp: () => ({
			getRequest: () => request,
		}),
	} as unknown as ExecutionContext

	const moduleRef = await Test.createTestingModule({
		providers: [
			AuthGuard,
			{ provide: CUSTOMER_RESOLVER, useValue: resolver },
			{ provide: MetricsService, useValue: metrics },
		],
	}).compile()

	return {
		guard: moduleRef.get(AuthGuard),
		metrics,
		resolver,
		context,
		request,
	}
}

describe('extractBearerToken', () => {
	it('extracts a token case-insensitively and trims surrounding whitespace', () => {
		expect(extractBearerToken('Bearer abc123')).toBe('abc123')
		expect(extractBearerToken('bearer abc123')).toBe('abc123')
		expect(extractBearerToken('  Bearer   spaced-token  ')).toBe('spaced-token')
	})

	it('returns null for missing, malformed, and empty values', () => {
		expect(extractBearerToken(undefined)).toBeNull()
		expect(extractBearerToken('')).toBeNull()
		expect(extractBearerToken('Basic abc')).toBeNull()
		expect(extractBearerToken('Bearer')).toBeNull()
		expect(extractBearerToken('Bearer   ')).toBeNull()
	})
})

describe('AuthGuard', () => {
	it('resolves a valid token to its customer via the SHA-256 hash, never the raw token', async () => {
		const rawToken = 'super-secret-token'
		const expectedHash = createHash('sha256').update(rawToken).digest('hex')
		const fixture = await createGuard(`Bearer ${rawToken}`)
		fixture.resolver.resolveByApiKeyHash.mockResolvedValue({
			id: 'customer-1',
			name: 'Acme',
		})

		await expect(fixture.guard.canActivate(fixture.context)).resolves.toBe(true)

		expect(fixture.resolver.resolveByApiKeyHash).toHaveBeenCalledExactlyOnceWith(expectedHash)
		expect(fixture.resolver.resolveByApiKeyHash).not.toHaveBeenCalledWith(rawToken)
		expect(fixture.request.customer).toEqual({ id: 'customer-1', name: 'Acme' })
		expect(fixture.metrics.recordGuardRejection).not.toHaveBeenCalled()
	})

	it('rejects a missing token without consulting the resolver', async () => {
		const fixture = await createGuard(undefined)

		await expect(fixture.guard.canActivate(fixture.context)).rejects.toMatchObject({
			code: 'UNAUTHORIZED',
		})

		expect(fixture.metrics.recordGuardRejection).toHaveBeenCalledWith('UNAUTHORIZED')
		expect(fixture.resolver.resolveByApiKeyHash).not.toHaveBeenCalled()
	})

	it('rejects a malformed Authorization header without consulting the resolver', async () => {
		const fixture = await createGuard('Basic abc')

		await expect(fixture.guard.canActivate(fixture.context)).rejects.toMatchObject({
			code: 'UNAUTHORIZED',
		})

		expect(fixture.metrics.recordGuardRejection).toHaveBeenCalledWith('UNAUTHORIZED')
		expect(fixture.resolver.resolveByApiKeyHash).not.toHaveBeenCalled()
	})

	it('rejects an unknown token hash with UNAUTHORIZED', async () => {
		const fixture = await createGuard('Bearer unknown-token')
		fixture.resolver.resolveByApiKeyHash.mockResolvedValue(null)

		await expect(fixture.guard.canActivate(fixture.context)).rejects.toMatchObject({
			code: 'UNAUTHORIZED',
		})

		expect(fixture.metrics.recordGuardRejection).toHaveBeenCalledWith('UNAUTHORIZED')
		expect(fixture.resolver.resolveByApiKeyHash).toHaveBeenCalledOnce()
	})
})

@Injectable()
class CustomerAttachingGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		const request = context.switchToHttp().getRequest<AuthenticatedRequest>()
		request.customer = { id: 'customer-1', name: 'Acme' }

		return true
	}
}

@Controller('customer')
class CustomerController {
	@Get('resolved')
	@UseGuards(CustomerAttachingGuard)
	resolved(@CurrentCustomer() customer: CustomerIdentity): CustomerIdentity {
		return customer
	}

	@Get('anonymous')
	anonymous(@CurrentCustomer() customer: CustomerIdentity): CustomerIdentity {
		return customer
	}
}

describe('CurrentCustomer', () => {
	let app: INestApplication

	beforeAll(async () => {
		const moduleRef = await Test.createTestingModule({
			controllers: [CustomerController],
		}).compile()

		app = moduleRef.createNestApplication()
		await app.init()
	})

	afterAll(async () => {
		await app.close()
	})

	it('resolves the customer attached to the request', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/customer/resolved')
			.expect(200)

		expect(response.body).toEqual({ id: 'customer-1', name: 'Acme' })
	})

	it('throws UNAUTHORIZED when no customer is attached', async () => {
		const response = await request(app.getHttpServer() as unknown as Server)
			.get('/customer/anonymous')
			.expect(401)

		expect(response.body).toMatchObject({ code: 'UNAUTHORIZED' })
	})
})
