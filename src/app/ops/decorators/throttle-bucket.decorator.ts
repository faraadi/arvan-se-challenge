import { SetMetadata } from '@nestjs/common'

/** Metadata marker naming the throttler bucket a route opts into. */
export const THROTTLE_BUCKET = 'throttleBucket'

/** Declares the route's throttler bucket. Marker only — the limit lives in the bucket's registered options. */
export const ThrottleBucket
	= (bucket: 'submit' | 'capacityView'): MethodDecorator & ClassDecorator =>
		SetMetadata(THROTTLE_BUCKET, bucket)
