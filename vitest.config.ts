import { resolve } from 'node:path'

import { defineConfig } from 'vitest/config'

/**
 * Three test projects with different scheduling needs:
 * - `unit` — the src/ tree, no database, free to run files in parallel.
 * - `integration` — real PostgreSQL; suites create their own FK-safe
 *   fixtures, so files still run in parallel.
 * - `e2e` — the full HTTP surface over the shared database: the journeys
 *   assert EXACT capacity-counter deltas, so a parallel worker submitting
 *   concurrently would race them; this project pins `fileParallelism: false`.
 * The per-project `include` patterns are disjoint, so `vitest run` (no
 * selector) executes every project, and the package scripts select one with
 * `--project`.
 */
export default defineConfig({
	resolve: {
		alias: {
			'@': resolve(__dirname, 'src'),
		},
	},
	test: {
		environment: 'node',
		setupFiles: ['test/setup-env.ts'],
		globals: false,
		clearMocks: true,
		restoreMocks: true,
		coverage: {
			provider: 'v8',
			include: ['src/app/**/*.ts', 'src/lib/**/*.ts'],
			exclude: ['**/*.spec.ts', '**/*.d.ts'],
			thresholds: {
				lines: 90,
				branches: 90,
			},
			reporter: ['text', 'json-summary'],
		},
		projects: [
			{
				test: {
					name: 'unit',
					include: ['src/**/*.spec.ts'],
					isolate: false,
				},
			},
			{
				test: {
					name: 'integration',
					include: ['test/integration/**/*.spec.ts'],
				},
			},
			{
				test: {
					name: 'e2e',
					include: ['test/e2e/**/*.spec.ts'],
					fileParallelism: false,
				},
			},
		],
	},
})
