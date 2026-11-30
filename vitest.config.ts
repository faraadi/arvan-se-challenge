import { resolve } from 'node:path'

import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: {
		alias: {
			'@': resolve(__dirname, 'src'),
		},
	},
	test: {
		environment: 'node',
		setupFiles: ['test/setup-env.ts'],
		include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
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
	},
})
