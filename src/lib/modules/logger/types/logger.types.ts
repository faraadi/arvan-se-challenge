/** The rolling structured logger's construction options. */
import type { DestinationStream } from 'pino'

export interface LoggerServiceOptions {
	level: string
	dir: string
	retentionDays: number
	destination?: DestinationStream
}
