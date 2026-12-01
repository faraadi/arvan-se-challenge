/** One request's draw against a (customer, product) contract, in product units. */
export interface ContractUsage {
	customerId: string
	productId: string
	qty: bigint
}

/**
 * The contract knobs and maintained usage counters, as read back after an
 * increment. Returned to the submit orchestrator under the row lock so it can
 * evaluate gate 4 (`maxPerCustomer`) without reading the quotas table itself.
 */
export interface ContractRow {
	ceiling: bigint
	maxPerCustomer: number | null
	reserved: bigint
	allocated: bigint
}
