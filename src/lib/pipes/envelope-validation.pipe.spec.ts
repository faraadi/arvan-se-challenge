import { IsString } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { BadRequestException } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { EnvelopeValidationPipe } from '@/lib/pipes/envelope-validation.pipe'

import type { ArgumentMetadata } from '@nestjs/common'

class BodyDto {
	@IsString()
	prop!: string
}

const BODY_META: ArgumentMetadata = { type: 'body', metatype: BodyDto, data: '' }
const QUERY_META: ArgumentMetadata = { type: 'query', metatype: BodyDto, data: '' }
const PARAM_META: ArgumentMetadata = { type: 'param', metatype: BodyDto, data: 'id' }

describe('EnvelopeValidationPipe', () => {
	const pipe = new EnvelopeValidationPipe()

	it('passes valid values through untouched', async () => {
		await expect(pipe.transform({ prop: 'value' }, BODY_META)).resolves.toEqual({ prop: 'value' })
	})

	it('strips unknown properties (whitelist) while transforming', async () => {
		await expect(
			pipe.transform({ prop: 'value', intruder: 'nope' }, BODY_META),
		).resolves.toEqual({ prop: 'value' })
	})

	it('remaps body rejections to INVALID_BODY, keeping the stock cause', async () => {
		let caught: unknown

		try {
			await pipe.transform({ prop: 42 }, BODY_META)
		}
		catch (cause: unknown) {
			caught = cause
		}

		expect(caught).toBeInstanceOf(AppException)
		const app = caught as AppException

		expect(app.code).toBe('INVALID_BODY')
		expect(app.cause).toBeInstanceOf(BadRequestException)
	})

	it('remaps query rejections to INVALID_QUERY', async () => {
		await expect(pipe.transform({ prop: 42 }, QUERY_META)).rejects.toMatchObject({
			code: 'INVALID_QUERY',
		})
	})

	it('remaps path-param rejections to INVALID_QUERY', async () => {
		await expect(pipe.transform({ prop: 42 }, PARAM_META)).rejects.toMatchObject({
			code: 'INVALID_QUERY',
		})
	})
})
