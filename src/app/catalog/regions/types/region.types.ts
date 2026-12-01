/**
 * The catalog's public projection of a Region. Only the fields consumers need
 * leave the module — the ORM row never crosses the service boundary.
 */
export interface RegionView {
	id: string
	code: string
	name: string
}
