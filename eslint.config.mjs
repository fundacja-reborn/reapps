import nx from '@nx/eslint-plugin';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: ['**/dist']
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: [
            '^.*/eslint(\\.base)?\\.config\\.[cm]?js$',
            // Repo-level dev tooling imported by guard specs: the `scripts`
            // project (scripts/project.json) is not a package, so specs reach
            // it by relative path. Nx still records the dependency from these
            // imports, so a change in scripts/ runs the specs that test it.
            '^.*/scripts/(check-rtl-direction|check-theme-colors|supported-locales|i18n-messages|i18n-export|i18n-import|i18n-review)\\.mjs$'
          ],
          depConstraints: [
            {
              sourceTag: '*',
              onlyDependOnLibsWithTags: ['*']
            }
          ]
        }
      ]
    }
  },
  {
    files: [
      '**/*.ts',
      '**/*.tsx',
      '**/*.cts',
      '**/*.mts',
      '**/*.js',
      '**/*.jsx',
      '**/*.cjs',
      '**/*.mjs'
    ],
    // Override or add rules here
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      // No native alert / confirm / prompt: in the desktop shell
      // tauri-plugin-dialog turns confirm() into a Promise, which is always
      // truthy, so `if (confirm(...))` would go ahead without asking. Use the
      // app's own dialogs. The apps' eslint configs do not extend this one and
      // carry the same rule; the .svelte files of @reborn/ui, which no eslint
      // config lints, are checked by its ui-source-guards spec.
      'no-alert': 'error'
    }
  },
  {
    ignores: ['packages/database/**'],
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
