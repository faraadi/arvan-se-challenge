import { existsSync, readFileSync } from 'node:fs'

// Load local environment variables for integration/e2e tests (for example
// TEST_DATABASE_URL). Variables already exported by the caller/CI win; a
// missing .env is a no-op because CI exports its own variables.
const ENV_FILE = '.env'

function stripQuotes(value: string): string {
	const first = value.at(0)
	const last = value.at(-1)

	if (
		value.length >= 2
		&& (first === '\'' || first === '"')
		&& first === last
	) {
		return value.slice(1, -1)
	}

	return value
}

if (existsSync(ENV_FILE)) {
	for (const line of readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
		const trimmed = line.trim()

		if (trimmed === '' || trimmed.startsWith('#')) {
			continue
		}

		const separator = trimmed.indexOf('=')

		if (separator <= 0) {
			continue
		}

		const key = trimmed.slice(0, separator).trim()
		const value = stripQuotes(trimmed.slice(separator + 1).trim())

		process.env[key] ??= value
	}
}
