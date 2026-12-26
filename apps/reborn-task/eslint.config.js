import js from '@eslint/js';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

/** @type {import('eslint').Linter.FlatConfig[]} */
export default [
	{
		ignores: [
			'**/build/**',
			'**/build-native/**',
			'**/build-desktop/**',
			'**/src-tauri/**',
			'**/android/**',
			'**/ios/**',
			'**/.svelte-kit/**',
			'**/dist/**',
			'**/node_modules/**'
		]
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs['flat/recommended'],
	prettier,
	...svelte.configs['flat/prettier'],
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node
			}
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser
			}
		},
		rules: {
			// Svelte template usage is invisible to @typescript-eslint - rely on svelte-check instead
			'@typescript-eslint/no-unused-vars': 'off',
			// Static option lists (themes, languages, etc.) don't need keys
			'svelte/require-each-key': 'warn'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.d.ts'],
		rules: {
			// DOM globals are valid TS types not known to ESLint
			'no-undef': 'off',
			// Triple-slash references are valid in .d.ts files
			'@typescript-eslint/triple-slash-reference': 'off'
		}
	},
	{
		// No native alert / confirm / prompt. In the desktop shell
		// tauri-plugin-dialog replaces window.alert and window.confirm with IPC
		// calls the page has no permission for (src-tauri/capabilities): alert
		// shows nothing, and confirm returns a Promise, which is always truthy, so
		// `if (confirm(...))` would go ahead without asking. Use the app's own
		// dialogs. Same rule as re/notes; this config does not extend the root one.
		rules: {
			'no-alert': 'error'
		}
	},
	{
		// Destructuring a prop solely to omit it from a `...rest` spread is a
		// deliberate pattern (e.g. stripping refreshToken from a response body
		// so it's never serialized), not dead code. Excludes *.svelte.ts, where
		// no-unused-vars stays off (template usage is invisible to the TS rule).
		files: ['**/*.ts'],
		ignores: ['**/*.svelte.ts'],
		rules: {
			'@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }]
		}
	},
	{
		// Database access goes through the scoped clients of @reborn/database
		// (forUser, forLogin, forRefreshToken, forShareSlug, forJob): each query
		// declares who it acts for, and Row Level Security in the database relies on
		// it. The plain Prisma client is not exported; these rules keep it from
		// coming back through an import or a Prisma-level transaction.
		rules: {
			'no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: '@reborn/database',
							importNames: ['prisma', 'PrismaClient'],
							message:
								'Use a scoped client (forUser, forLogin, forRefreshToken, forShareSlug, forJob) so the query declares who it acts for.'
						}
					]
				}
			],
			'no-restricted-syntax': [
				'error',
				{
					selector: "MemberExpression[property.name='$transaction']",
					message:
						'Use transaction(fn) of a scoped client: $transaction would run without the database context.'
				}
			]
		}
	}
];
