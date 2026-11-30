import type { ResourceCode } from './resources'

export interface CapacityTotal {
	resource: ResourceCode
	tehran: bigint
	shiraz: bigint
}

/**
 * Deliberately scarce pools: public IPs in Tehran (5) and GPUs in Tehran (4).
 * Everything else is abundant for local evaluation.
 */
export const CAPACITY_TOTALS: readonly CapacityTotal[] = [
	{ resource: 'cpu', tehran: 1_000_000n, shiraz: 1_000_000n },
	{ resource: 'ram', tehran: 4_000_000n, shiraz: 4_000_000n },
	{ resource: 'storage', tehran: 1_000_000n, shiraz: 1_000_000n },
	{ resource: 'gpu', tehran: 4n, shiraz: 8n },
	{ resource: 'ip', tehran: 5n, shiraz: 1000n },
	{ resource: 'managed', tehran: 100n, shiraz: 100n },
]
