import { describe, expect, it } from 'vitest'

import { HEALTH_OK, type HealthResponse } from '@/types'

describe('shared health type', () => {
	it('exposes the healthy constant as a health response', () => {
		const response: HealthResponse = { ok: HEALTH_OK }

		expect(response.ok).toBe(true)
	})
})
