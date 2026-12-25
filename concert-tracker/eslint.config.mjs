import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

export default defineConfig([
  ...nextVitals,
  // Playwright's fixtures have a function called `use`
  { files: ['ui-tests/**'], rules: { 'react-hooks/rules-of-hooks': 'off' } },
  // The image's Node knows English only (Alpine's ICU data) and writes any other locale as American English (#353)
  {
    files: ['app/**', 'lib/**'],
    rules: {
      'no-restricted-syntax': ['error', ...["[callee.object.name='Intl']", '[callee.property.name=/^toLocale/]'].map((what) => ({
        selector: `${what}[arguments.0.value][arguments.0.value!=/^en/]`,
        message: 'On the server Node knows English locales only: use one, and formatToParts() to read a date.',
      }))],
    },
  },
  globalIgnores(['.next/**', 'ui-tests/out/**', 'next-env.d.ts']),
]);
