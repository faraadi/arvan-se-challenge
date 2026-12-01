import { describe, expect, it } from 'vitest'

import { AppException } from '@/lib/utils/app.exception'
import { decodeCursor, encodeCursor } from '@/lib/utils/cursor'

describe('cursor', () => {
	it('round-trips a cursor', () => {
		const createdAt = new Date('2026-12-01T12:34:56.789Z')
		const decoded = decodeCursor(encodeCursor({ createdAt, id: 'req-123' }))

		expect(decoded.id).toBe('req-123')
		expect(decoded.createdAt.toISOString()).toBe(createdAt.toISOString())
	})

	it('encodes base64url without +, /, or padding', () => {
		const raw = encodeCursor({
			createdAt: new Date('2026-12-01T00:00:00.000Z'),
			id: 'a',
		})

		expect(raw).not.toContain('+')
		expect(raw).not.toContain('/')
		expect(raw).not.toContain('=')
	})

	it('rejects malformed base64', () => {
		expect(() => decodeCursor('!!!not-base64!!!')).toThrow(AppException)
	})

	it('rejects non-canonical base64url around an otherwise valid cursor', () => {
		const valid = encodeCursor({
			createdAt: new Date('2026-12-01T12:34:56.789Z'),
			id: 'req-1',
		})
		const corrupted = [
			`!${valid}`,
			`${valid}!`,
			`${valid}=`,
			`${valid.slice(0, -1)}!`,
		]

		for (const cursor of corrupted) {
			let caught: unknown

			try {
				decodeCursor(cursor)
			}
			catch (error: unknown) {
				caught = error
			}

			expect(caught).toBeInstanceOf(AppException)
			expect((caught as AppException).code).toBe('INVALID_QUERY')
		}
	})

	it('rejects a payload without a separator', () => {
		expect(() => decodeCursor(Buffer.from('just-an-id').toString('base64url')))
			.toThrow(AppException)
	})

	it('rejects a non-canonical timestamp', () => {
		expect(() => decodeCursor(Buffer.from('not-a-date,id').toString('base64url')))
			.toThrow(AppException)
		expect(() => decodeCursor(Buffer.from('2026-12-01,id').toString('base64url')))
			.toThrow(AppException)
	})

	it('rejects an empty id', () => {
		expect(() => decodeCursor(Buffer.from('2026-12-01T00:00:00.000Z,').toString('base64url')))
			.toThrow(AppException)
	})

	it('uses the INVALID_QUERY code', () => {
		let caught: unknown

		try {
			decodeCursor('!!!not-base64!!!')
		}
		catch (error: unknown) {
			caught = error
		}

		expect(caught).toBeInstanceOf(AppException)
		expect((caught as AppException).code).toBe('INVALID_QUERY')
	})
})
