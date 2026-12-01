import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'

import type { ArgumentMetadata, PipeTransform } from '@nestjs/common'

/**
 * The single validation boundary: the stock `ValidationPipe` retyped so its
 * rejections carry the envelope's boundary codes (docs/design/api.md).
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
