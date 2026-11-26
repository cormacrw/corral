// @ts-check
// The web lint rules, for the shell (apps/web-ui) and every layer. Each package
// runs `eslint .` with its own Nuxt-generated base (`.nuxt/eslint.config.mjs`,
// from `nuxt prepare`) and appends these.
import { fileURLToPath } from 'node:url'
import betterTailwindcss from 'eslint-plugin-better-tailwindcss'
import { getDefaultAttributes } from 'eslint-plugin-better-tailwindcss/api/defaults'
import { sharedVocabulary } from '../../../eslint.config.mjs'

const API = '(^|/)queries/api(\\.[cm]?[jt]s)?$'

/** @param {{ shell?: boolean }} [options] `shell` allows `~/`, which is the shell's own app folder */
export function webLint({ shell = false } = {}) {
  // In a layer, `~` and `@` mean the app extending it, so they'd reach into
  // the shell. Only stock shadcn-vue uses `@` (the ui layer's app folder).
  const shellAlias = shell
    ? []
    : [{ regex: '^[~@]/', message: 'In a layer, ~ and @ are the app that extends it. Import with #layers/<name>/app/… instead.' }]
  const restricted = (/** @type {object[]} */ patterns) => patterns.length ? { 'no-restricted-imports': ['error', { patterns }] } : {}
  return [
    // Vendored from shadcn-vue, kept stock so `shadcn-vue diff` stays meaningful
    { ignores: ['app/components/ui/**'] },
    betterTailwindcss.configs['correctness-error'],
    {
      // Each module's app/queries is the only code that talks to its server
      files: ['app/**/*.{ts,vue}'],
      ignores: ['app/queries/**', '**/*.test.ts'],
      rules: {
        'no-restricted-imports': ['error', {
          patterns: [
            {
              regex: API,
              message: 'Only a module\'s app/queries talks to its server: add a query or mutation there. Errors are exported from its queries/client.'
            },
            {
              regex: '(^|/)queries/stream(\\.[cm]?[jt]s)?$',
              importNames: ['subscribeLive', 'subscribeReconnect'],
              message: 'Server events reach pages through the query cache. Add the query to the event in queries/dependencies.ts.'
            },
            ...shellAlias
          ]
        }],
        'no-restricted-syntax': ['error', ...sharedVocabulary, {
          selector: `ImportExpression[source.value=/${API.replaceAll('/', '\\/')}/]`,
          message: 'Only a module\'s app/queries talks to its server: add a query or mutation there.'
        }]
      }
    },
    {
      files: ['app/queries/**/*.ts'],
      ignores: ['**/*.test.ts'],
      rules: { ...restricted(shellAlias), 'no-restricted-syntax': ['error', ...sharedVocabulary] }
    },
    {
      files: ['**/*.test.ts'],
      rules: restricted(shellAlias)
    },
    {
      settings: {
        'better-tailwindcss': {
          entryPoint: fileURLToPath(new URL('./app/assets/css/main.css', import.meta.url)),
          attributes: [
            ...getDefaultAttributes(),
            ['-class$', [{ match: 'strings' }]],
            ['^v-bind:.*-class$', [{ match: 'strings' }]]
          ]
        }
      }
    },
    {
      // The main entry brings zod along. Types are fine; values come from /client.
      // The prototype's fixtures load apart from the app.
      files: ['app/**/*.{ts,vue}'],
      ignores: ['app/prototype/**', 'app/**/*.test.ts'],
      rules: {
        '@typescript-eslint/no-restricted-imports': ['error', { paths: [{ name: '@corral/contracts', allowTypeImports: true, message: 'Import runtime values from @corral/contracts/client.' }] }]
      }
    }
  ]
}
