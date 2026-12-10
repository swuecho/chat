import antfu from '@antfu/eslint-config'

export default antfu(
  {
    vue: true,
    typescript: true,
    ignores: ['dist/', 'public/', 'src/api/generated/'],
  },
  {
    rules: {
      // Browser diagnostics are part of the current error-reporting strategy.
      'no-console': 'off',
      // Composition API callbacks are commonly referenced before declaration.
      'ts/no-use-before-define': 'off',
      // Vue template event listeners use kebab-case throughout this application.
      'vue/custom-event-name-casing': 'off',

      // Rules added after @antfu/eslint-config 0.35 that only reshuffle existing code.
      // Kept off so the ESLint upgrade does not rewrite most of the codebase.
      'antfu/consistent-list-newline': 'off',
      'antfu/reasonable-newline': 'off',
      'antfu/top-level-function': 'off',
      'jsonc/sort-keys': 'off',
      'perfectionist/sort-exports': 'off',
      'perfectionist/sort-imports': 'off',
      'perfectionist/sort-named-exports': 'off',
      'perfectionist/sort-named-imports': 'off',
      // Existing artifact/validation regexes need a dedicated review before rewriting.
      'regexp/no-super-linear-backtracking': 'off',
    },
  },
)
