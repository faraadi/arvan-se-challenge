export interface HttpRequestObservation {
	method: string
	route: string
	status: string | number
	durationSeconds: number
}

export type SweepCycleResult = 'run' | 'skipped'
