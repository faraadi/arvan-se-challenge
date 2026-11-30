export const RESOURCES = [
	{ code: 'cpu', name: 'CPU', baseUnit: 'millicore' },
	{ code: 'ram', name: 'RAM', baseUnit: 'MiB' },
	{ code: 'storage', name: 'Storage', baseUnit: 'GiB' },
	{ code: 'gpu', name: 'GPU', baseUnit: 'count' },
	{ code: 'ip', name: 'Public IP', baseUnit: 'count' },
	{ code: 'managed', name: 'Managed service capacity', baseUnit: 'service unit' },
] as const

export type ResourceCode = (typeof RESOURCES)[number]['code']
