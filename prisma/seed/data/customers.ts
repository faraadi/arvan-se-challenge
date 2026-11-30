export const CUSTOMERS = [
	{ name: 'Alice', token: 'dev-token-alice' },
	{ name: 'Bob', token: 'dev-token-bob' },
	{ name: 'Carol', token: 'dev-token-carol' },
] as const

export type CustomerName = (typeof CUSTOMERS)[number]['name']
