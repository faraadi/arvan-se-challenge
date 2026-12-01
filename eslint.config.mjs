import globals from 'globals'
import eslint from '@eslint/js'
import nodePlugin from 'eslint-plugin-n'
import tseslint from 'typescript-eslint'
import vitest from '@vitest/eslint-plugin'
import { importX } from 'eslint-plugin-import-x'
import stylistic from '@stylistic/eslint-plugin'
import sonarjsPlugin from 'eslint-plugin-sonarjs'
import securityPlugin from 'eslint-plugin-security'
import perfectionist from 'eslint-plugin-perfectionist'

export default tseslint.config([
	{
		name: 'files-to-ignore',
		ignores: ['src/types/generated/**', 'prisma/factories/**', 'eslint.config.mjs'],
	},
	eslint.configs.recommended,
	tseslint.configs.strictTypeChecked,
	tseslint.configs.stylisticTypeChecked,
	securityPlugin.configs.recommended,
	nodePlugin.configs['flat/recommended-script'],
	importX.flatConfigs.recommended,
	importX.flatConfigs.typescript,
	sonarjsPlugin.configs.recommended,
	vitest.configs.recommended,
	stylistic.configs.customize({
		indent: 'tab',
		quotes: 'single',
		semi: false,
		jsx: false,
	}),
	{
		plugins: {
			perfectionist,
		},
		rules: {
			'perfectionist/sort-imports': ['error', {
				order: 'asc',
				newlinesBetween: 1,
				type: 'line-length',
				groups: [
					'value-builtin',
					'value-external',
					'value-internal',
					'value-parent',
					['value-sibling', 'value-index'],
					'ts-equals-import',
					'unknown',
					['type-import', 'type-parent', 'type-internal', 'type-sibling', 'type-index'],
				],
			}],
		},
	},
	{
		name: 'options',
		languageOptions: {
			globals: {
				...globals.node,
				...globals.jest,
			},
			sourceType: 'commonjs',
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
		settings: {
			'import-x/resolver': {
				typescript: true,
				node: true,
			},
		},
		rules: {
			'sort-imports': 0,
			'no-empty': ['error', {
				allowEmptyCatch: true,
			}],
			'no-console': 2,
			'no-unused-vars': 0,

			'@typescript-eslint/no-non-null-assertion': 0,
			'@typescript-eslint/interface-name-prefix': 0,
			'@typescript-eslint/explicit-function-return-type': 0,
			'@typescript-eslint/explicit-module-boundary-types': 0,
			'@typescript-eslint/no-extraneous-class': [1, { allowWithDecorator: true }],
			'@typescript-eslint/no-explicit-any': 1,
			'@typescript-eslint/no-unused-vars': [2, {
				caughtErrors: 'none',
				ignoreRestSiblings: true,
			}],
			'@typescript-eslint/restrict-template-expressions': 0,
			'@typescript-eslint/no-misused-promises': [1, {
				checksVoidReturn: false,
			}],
			'@typescript-eslint/no-unnecessary-type-parameters': 0,
			'@typescript-eslint/no-misused-spread': 1,
			'@typescript-eslint/no-inferrable-types': [1, {
				ignoreParameters: true,
				ignoreProperties: true,
			}],
			'@typescript-eslint/no-unnecessary-type-assertion': 0,

			'@stylistic/indent': [2, 'tab'],

			'import-x/newline-after-import': [2, {
				count: 1,
				exactCount: true,
				considerComments: true,
			}],
			'import-x/namespace': 0,
			'import-x/no-anonymous-default-export': 2,
			'import-x/order': 0,
			'import-x/no-useless-path-segments': 2,
			'import-x/no-self-import': 2,
			'import-x/no-absolute-path': 2,
			'import-x/no-mutable-exports': 2,
			'import-x/first': 2,

			'n/prefer-node-protocol': 2,
			'n/no-missing-import': 0,

			'sonarjs/todo-tag': 0,
			'sonarjs/no-ignored-exceptions': 0,
			'sonarjs/no-unused-vars': 0,
			'sonarjs/deprecation': 0,
			'sonarjs/no-commented-code': 0,
			'sonarjs/use-type-alias': 0,
			'sonarjs/cognitive-complexity': ['warn', 20],
			'sonarjs/unused-import': 0,
			'sonarjs/aws-restricted-ip-admin-access': 0,

			'security/detect-object-injection': 0,
		},
	},
	{
		name: 'spec-no-manual-service-instantiation',
		files: ['**/*.spec.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: 'NewExpression[callee.name=/Service$|Provider$|Repository$|Guard$|Processor$/]',
					message:
						'Instantiate services/providers through Test.createTestingModule (Nest DI) instead of `new`. See the nestjs-testing-patterns skill.',
				},
			],
		},
	},
	// AGENTS.md §8: config access is per-key through the injected ConfigService;
	// logging goes through the injected LoggerService. One block owns the import
	// restrictions — a later block with the same rule key would replace them.
	{
		name: 'configs-via-config-service-and-logger',
		files: ['src/**'],
		ignores: ['src/configs/**', 'src/app/app.module.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['@/configs', '@/configs/*', '@/configs/**'],
							message: 'Read configuration per key through the injected ConfigService — `get/getOrThrow<T>(\'scope.key\')`. Only app.module.ts may import @/configs (AGENTS.md §8).',
						},
					],
					paths: [
						{
							name: '@nestjs/common',
							importNames: ['Logger'],
							message: 'Use the injected LoggerService (src/lib/modules/logger).',
						},
					],
				},
			],
		},
	},
	// AGENTS.md §8: no `!` definite-assignment property assertions. Spec files
	// are excluded so this block does not clobber the spec block's
	// `no-restricted-syntax` (flat config: last block with a rule key wins).
	{
		name: 'no-definite-assignment',
		files: ['src/**'],
		ignores: ['**/*.spec.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: 'PropertyDefinition[definite=true]',
					message: 'No `!` definite-assignment assertions (AGENTS.md §8) — declare the property properly and assign it.',
				},
			],
		},
	},
	// AGENTS.md §8: constants live in `*.constant.ts`, helpers are private
	// methods or `utils/`. This block also re-declares the definite-assignment
	// selector — behavior files match both blocks, and the last rule key wins,
	// so losing either selector would silently un-ban it.
	{
		name: 'no-module-level-exports-in-behavior-files',
		files: ['src/**/*.{service,controller,repository}.ts'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector: 'PropertyDefinition[definite=true]',
					message: 'No `!` definite-assignment assertions (AGENTS.md §8) — declare the property properly and assign it.',
				},
				{
					// Anything exported except the class itself: exported
					// consts/functions (or re-exports) are organization bugs.
					selector: 'ExportNamedDeclaration:not(:has(ClassDeclaration))',
					message: 'Behavior files export only their class — constants belong in the module\'s `*.constant.ts`, helpers in `utils/` (AGENTS.md §8).',
				},
			],
		},
	},
	{
		name: 'lib-must-not-import-app',
		files: ['src/lib/**/*.ts'],
		rules: {
			'no-restricted-imports': ['error', {
				patterns: [
					{
						group: ['@/app', '@/app/*', '@/app/**', '**/app/**'],
						message:
							'src/lib must never import src/app (ADR 0020): the dependency direction is app → lib. Move shared code into src/lib or invert the dependency.',
					},
				],
			}],
		},
	},
])
