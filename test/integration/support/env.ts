/**
 * Integration-test bootstrap. Imported before anything that reads the
 * datasource, it pins the process to the dedicated test database so a stray
 * run can never touch the development data.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (testDatabaseUrl === undefined || testDatabaseUrl === '') {
	throw new Error(
		'TEST_DATABASE_URL is required for integration tests; '
		+ 'point it at the test database (see .env.example).',
	)
}

process.env.DATABASE_URL = testDatabaseUrl

export const TEST_DATABASE_URL: string = testDatabaseUrl
