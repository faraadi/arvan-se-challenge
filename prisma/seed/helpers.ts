import { createHash } from 'node:crypto'

export function sha256Hex(value: string): string {
	return createHash('sha256').update(value).digest('hex')
}

export function requireId(
	ids: ReadonlyMap<string, string>,
	key: string,
	kind: string,
): string {
	const id = ids.get(key)
	if (!id) {
		throw new Error(`Seed is missing the ${kind} id for "${key}"`)
	}
	return id
}
