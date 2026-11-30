export const PRODUCTS = [
	{ sku: 'vm-s', name: 'VM Small', maxPerRequest: 10n },
	{ sku: 'vm-m', name: 'VM Medium', maxPerRequest: 5n },
	{ sku: 'block-storage', name: 'Block Storage', maxPerRequest: 1000n },
	{ sku: 'public-ip', name: 'Public IP', maxPerRequest: 5n },
	{ sku: 'managed-k8s', name: 'Managed Kubernetes', maxPerRequest: 3n },
] as const

export type ProductSku = (typeof PRODUCTS)[number]['sku']
