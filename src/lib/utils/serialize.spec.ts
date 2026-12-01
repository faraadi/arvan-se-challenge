import { describe, expect, it } from 'vitest'
import { Expose, Transform } from 'class-transformer'

import { serialize } from '@/lib/utils/serialize'

/**
 * Local response DTO standing in for the deleted base DTO: the same pinned
 * timestamp coercions (`value?.toISOString() ?? null`) plus an exposed field,
 * so the spec keeps proving the `excludeExtraneousValues` boundary.
 */
class SampleDto {
	@Expose()
	id!: string

	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	createdAt!: string | null

	@Expose()
	@Transform(({ value }) => (value as Date | null | undefined)?.toISOString() ?? null)
	updatedAt!: string | null

	@Expose()
	@Transform(({ value }) => Number(value))
	quantity!: number
}

describe('serialize', () => {
	it('drops fields without @Expose()', () => {
		const result = serialize(SampleDto, {
			id: 'req-1',
			quantity: 4,
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
			updatedAt: null,
			internalSecret: 'must-not-leak',
		})

		expect(result.id).toBe('req-1')
		expect(result).not.toHaveProperty('internalSecret')
	})

	it('coerces bigint quantity to number', () => {
		const result = serialize(SampleDto, {
			id: 'req-1',
			quantity: 123n,
			createdAt: null,
			updatedAt: null,
		})

		expect(result.quantity).toBe(123)
		expect(typeof result.quantity).toBe('number')
	})

	it('serializes Date to an RFC 3339 UTC string', () => {
		const result = serialize(SampleDto, {
			id: 'req-1',
			quantity: 1,
			createdAt: new Date('2026-12-01T12:34:56.789Z'),
			updatedAt: undefined,
		})

		expect(result.createdAt).toBe('2026-12-01T12:34:56.789Z')
		expect(result.updatedAt).toBeNull()
	})

	it('serializes null timestamps to null', () => {
		const result = serialize(SampleDto, {
			id: 'req-1',
			quantity: 1,
			createdAt: null,
			updatedAt: null,
		})

		expect(result.createdAt).toBeNull()
		expect(result.updatedAt).toBeNull()
	})

	it('returns an instance of the DTO class', () => {
		const result = serialize(SampleDto, {
			id: 'req-1',
			quantity: 1,
			createdAt: null,
			updatedAt: null,
		})

		expect(result).toBeInstanceOf(SampleDto)
	})
})
