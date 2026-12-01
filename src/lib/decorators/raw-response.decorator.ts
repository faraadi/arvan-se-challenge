import { SetMetadata } from '@nestjs/common'

/** * Metadata key marking a handler (or whole controller) whose response must */
export const RAW_RESPONSE_KEY = 'rawResponse'

export const RawResponse = (): MethodDecorator & ClassDecorator =>
	SetMetadata(RAW_RESPONSE_KEY, true)
