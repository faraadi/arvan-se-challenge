import type { ProductSku } from './products'
import type { CustomerName } from './customers'

export interface QuotaSeed {
	customer: CustomerName
	sku: ProductSku
	ceiling: bigint
	maxPerCustomer: number
}

/**
 * Carol intentionally has no vm-m row and nobody has a managed-k8s row: the
 * absent contract rows exercise the NO_QUOTA_ROW rejection path.
 */
export const QUOTAS: readonly QuotaSeed[] = [
	{ customer: 'Alice', sku: 'vm-s', ceiling: 10n, maxPerCustomer: 3 },
	{ customer: 'Alice', sku: 'vm-m', ceiling: 5n, maxPerCustomer: 2 },
	{ customer: 'Alice', sku: 'block-storage', ceiling: 2000n, maxPerCustomer: 500 },
	{ customer: 'Alice', sku: 'public-ip', ceiling: 10n, maxPerCustomer: 5 },
	{ customer: 'Bob', sku: 'vm-s', ceiling: 6n, maxPerCustomer: 2 },
	{ customer: 'Bob', sku: 'block-storage', ceiling: 500n, maxPerCustomer: 100 },
	{ customer: 'Bob', sku: 'public-ip', ceiling: 4n, maxPerCustomer: 2 },
	{ customer: 'Carol', sku: 'vm-s', ceiling: 4n, maxPerCustomer: 1 },
	{ customer: 'Carol', sku: 'block-storage', ceiling: 200n, maxPerCustomer: 50 },
	{ customer: 'Carol', sku: 'public-ip', ceiling: 2n, maxPerCustomer: 1 },
]
