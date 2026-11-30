export const REGIONS = [
	{ code: 'tehran', name: 'Tehran' },
	{ code: 'shiraz', name: 'Shiraz' },
] as const

export type RegionCode = (typeof REGIONS)[number]['code']
