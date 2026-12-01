import { createHash } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'

import { ContractsRepository } from '@/app/contracts/providers/contracts.repository'

import type { Prisma } from '@prisma/client'
import type { CustomerIdentity, CustomerResolver } from '@/lib/guards/auth.guard'
import type { ContractRow, ContractUsage } from '@/app/contracts/types/contracts.types'

/** The only form of an API key that is ever stored, logged, or looked up. */
function hashApiKey(rawKey: string): string {
	return createHash('sha256').update(rawKey).digest('hex')
}

/**
 * Owns the customer identity and contract use cases. Authentication hashes the
 * presented key exactly once and looks up the digest; `resolveByApiKeyHash` is
 * the lib guard's seam, which has already hashed. Contract writes delegate to
 * the repository on the caller's transaction, preserving the global lock order.
 */
@Injectable()
export class ContractsService implements CustomerResolver {
	constructor(
		@Inject(ContractsRepository) private readonly contracts: ContractsRepository,
	) {}

	/** Hashes the raw API key and resolves its customer, or `null` when unknown. */
	authenticate(rawKey: string): Promise<CustomerIdentity | null> {
		return this.contracts.findByApiKeyHash(hashApiKey(rawKey))
	}

	/** `CUSTOMER_RESOLVER` seam: the guard passes the 64-character SHA-256 digest. */
	resolveByApiKeyHash(apiKeyHash: string): Promise<CustomerIdentity | null> {
		return this.contracts.findByApiKeyHash(apiKeyHash)
	}

	/**
	 * Submit gates 3 + 5: increment the contract usage row, verify the ceiling,
	 * and return the locked snapshot. Gate 4 (`maxPerCustomer`) is evaluated by
	 * the orchestrator on this snapshot — it never reads the quotas table.
	 */
	reserveContract(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<ContractRow> {
		return this.contracts.reserve(tx, usage)
	}

	/** Confirm: move reserved usage into allocated, without a ceiling check. */
	async commitContractUsage(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<void> {
		await this.contracts.commit(tx, usage)
	}

	/** Cancel and expiry: return reserved usage to the contract. */
	async releaseContractUsage(tx: Prisma.TransactionClient, usage: ContractUsage): Promise<void> {
		await this.contracts.release(tx, usage)
	}
}
