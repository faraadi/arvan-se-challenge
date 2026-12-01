import { plainToInstance } from 'class-transformer'

import type { ClassConstructor } from 'class-transformer'

/**
 * The single class-transformer boundary (ADR 0021). `excludeExtraneousValues`
 * is set here and nowhere else: a field exists on the wire only if the
 * response DTO declares `@Expose()` on it. List inputs stay lists — the
 * overload keeps the array shape visible at the call site.
 */
export function serialize<T>(dto: ClassConstructor<T>, input: readonly unknown[]): T[]
export function serialize<T>(dto: ClassConstructor<T>, input: unknown): T
export function serialize<T>(dto: ClassConstructor<T>, input: unknown): T | T[] {
	return plainToInstance(dto, input, { excludeExtraneousValues: true })
}
