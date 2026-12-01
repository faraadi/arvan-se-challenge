/** Extracts the raw Bearer token from an `Authorization` header value; `null` when missing, malformed, or empty. */
export function extractBearerToken(header: string | undefined): string | null {
	const trimmed = header?.trim()

	if (trimmed === undefined || trimmed === '') {
		return null
	}

	const scheme = 'bearer '

	if (!trimmed.toLowerCase().startsWith(scheme)) {
		return null
	}

	// The `startsWith(scheme)` guard plus the outer `.trim()` guarantee the
	// remainder is non-empty, so no further emptiness check is needed.
	return trimmed.slice(scheme.length).trim()
}
