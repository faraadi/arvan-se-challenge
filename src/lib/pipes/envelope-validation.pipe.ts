import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'

import type { ArgumentMetadata, PipeTransform } from '@nestjs/common'

/**
 * The single validation boundary — the stock `ValidationPipe` retyped onto
 * the envelope's boundary codes (docs/design/api.md).
 *
 * Nest pipes run in a fixed order (global, then controller, then route,
 * then param-level), each pass feeding the next, so a param-level
 * `ValidationPipe` with a custom `exceptionFactory` can never fire: the
 * global pipe throws first. The location distinction — query/path failures
 * are `INVALID_QUERY`, body failures `INVALID_BODY` — is only visible here,
 * in `metadata.type`, so this class is registered globally and no
 * param-level validation pipe exists.
 *
 * Structural rules live on the DTOs (`@IsInt`, `@IsRFC3339`, …); the
 * semantic value rules that own dedicated codes stay in the controllers
 * (e.g. `quantity < 1` → `QUANTITY_BELOW_MINIMUM`, mixed pagination →
 * `INVALID_QUERY`) — those are domain decisions, not payload shape.
 */
@Injectable()
export class EnvelopeValidationPipe extends ValidationPipe implements PipeTransform {
	constructor() {
		super({ transform: true, whitelist: true })
	}

	override async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
		try {
			return await super.transform(value, metadata)
		}
		catch (cause: unknown) {
			if (!(cause instanceof BadRequestException)) {
				throw cause
			}

			throw this.remap(cause, metadata)
		}
	}

	/** Path and query rejections share `INVALID_QUERY`; everything else is a body. */
	private remap(cause: BadRequestException, metadata: ArgumentMetadata): AppException {
		if (metadata.type === 'query' || metadata.type === 'param') {
			return new AppException('INVALID_QUERY', { cause })
		}

		return new AppException('INVALID_BODY', { cause })
	}
}
