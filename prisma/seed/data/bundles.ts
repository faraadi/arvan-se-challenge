import type { ProductSku } from './products'
import type { ResourceCode } from './resources'

export interface BundleLine {
	sku: ProductSku
	resource: ResourceCode
	quantityPerUnit: bigint
}

export const BUNDLE_LINES: readonly BundleLine[] = [
	{ sku: 'vm-s', resource: 'cpu', quantityPerUnit: 2000n },
	{ sku: 'vm-s', resource: 'ram', quantityPerUnit: 4096n },
	{ sku: 'vm-s', resource: 'storage', quantityPerUnit: 50n },
	{ sku: 'vm-s', resource: 'ip', quantityPerUnit: 1n },
	{ sku: 'vm-m', resource: 'cpu', quantityPerUnit: 4000n },
	{ sku: 'vm-m', resource: 'ram', quantityPerUnit: 8192n },
	{ sku: 'vm-m', resource: 'storage', quantityPerUnit: 100n },
	{ sku: 'vm-m', resource: 'ip', quantityPerUnit: 1n },
	{ sku: 'block-storage', resource: 'storage', quantityPerUnit: 1n },
	{ sku: 'public-ip', resource: 'ip', quantityPerUnit: 1n },
	{ sku: 'managed-k8s', resource: 'managed', quantityPerUnit: 1n },
	{ sku: 'managed-k8s', resource: 'cpu', quantityPerUnit: 2000n },
	{ sku: 'managed-k8s', resource: 'ram', quantityPerUnit: 4096n },
]
