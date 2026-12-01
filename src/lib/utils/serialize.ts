import { plainToInstance } from 'class-transformer'

import type { ClassConstructor } from 'class-transformer'

/**
 * The single class-transformer boundary (ADR 0021). `excludeExtraneousValues`
 * is set here and nowhere else: a field exists on the wire only if the
 * response DTO declares `@Expose()` on it.
 */
export function serialize<T>(dto: ClassConstructor<T>, input: unknown): T {
	return plainToInstance(dto, input, { excludeExtraneousValues: true })
}
