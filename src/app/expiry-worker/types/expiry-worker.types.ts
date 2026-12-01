/** One sweep cycle's verdict: it ran and expired N requests, or was skipped (lease held). */
export interface SweepCycleOutcome {
	result: 'run' | 'skipped'
	expired: number
}
