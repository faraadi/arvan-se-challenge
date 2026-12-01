/**
 * Resolves the response locale from an `Accept-Language` header: the first
 * tag wins, `fa*` maps to Persian, everything else falls back to English
 * (ADR 0015 — English and Persian catalogs).
 */
export function resolveLocaleFromHeader(header: string | undefined): 'en' | 'fa' {
	const firstTag = header?.split(',')[0]?.trim().toLowerCase() ?? ''

	return firstTag.startsWith('fa') ? 'fa' : 'en'
}
