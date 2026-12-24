import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

export default defineConfig([
  ...nextVitals,
  {
    // New in eslint-config-next 16: what the React Compiler wants of a component. We don't use it, and
    // 38 places would have to change first.
    rules: {
      'react-hooks/immutability': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  // Playwright's fixtures have a function called `use`
  { files: ['ui-tests/**'], rules: { 'react-hooks/rules-of-hooks': 'off' } },
  globalIgnores(['.next/**', 'ui-tests/out/**', 'next-env.d.ts']),
]);
