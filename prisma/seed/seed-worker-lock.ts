import { SWEEP_LOCK_NAME } from './data/worker-lock'

import type { Prisma } from '@prisma/client'

export async function seedWorkerLock(
	tx: Prisma.TransactionClient,
): Promise<void> {
	await tx.workerLock.upsert({
		where: { name: SWEEP_LOCK_NAME },
		// An expired lease lets the first sweeper start; later seeds must not
		// steal an in-flight lease, so the update branch is empty.
		create: { name: SWEEP_LOCK_NAME, lockedUntil: new Date(0) },
		update: {},
	})
}
