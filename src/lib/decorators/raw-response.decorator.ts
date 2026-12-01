import { SetMetadata } from '@nestjs/common'

/**
 * Metadata key marking a handler (or whole controller) whose response must
 * bypass the JSON envelope — the Prometheus `/metrics` endpoint returns raw
 * text and cannot carry `{ data, meta, ok }`.
 */
export const RAW_RESPONSE_KEY = 'rawResponse'

export const RawResponse = (): MethodDecorator & ClassDecorator =>
	SetMetadata(RAW_RESPONSE_KEY, true)
