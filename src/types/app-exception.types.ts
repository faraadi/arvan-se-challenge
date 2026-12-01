export interface AppExceptionOptions {
	status?: number
	data?: unknown
	meta?: Record<string, unknown>
	cause?: unknown
}
