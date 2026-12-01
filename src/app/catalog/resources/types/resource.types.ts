/**
 * The catalog's public projection of a Resource. `baseUnit` names the unit
 * every quantity for this resource is expressed in.
 */
export interface ResourceView {
	id: string
	code: string
	name: string
	baseUnit: string
}
