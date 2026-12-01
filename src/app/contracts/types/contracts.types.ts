/** One request's draw against a (customer, product) contract, in product units. */
export interface ContractUsage {
	customerId: string
	productId: string
	qty: bigint
}

/** The contract knobs and maintained usage counters, as read back after the increment. */
export interface ContractRow {
	ceiling: bigint
	maxPerCustomer: number | null
	reserved: bigint
	allocated: bigint
}
