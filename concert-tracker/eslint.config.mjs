import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

export default defineConfig([
  ...nextVitals,
  {
    // What the React Compiler wants of a component, new in eslint-config-next 16. Off until the 28 places
    // that set state in an effect are changed, many of them to ask for their data once on the page (#303).
    rules: { 'react-hooks/set-state-in-effect': 'off' },
  },
  // Playwright's fixtures have a function called `use`
  { files: ['ui-tests/**'], rules: { 'react-hooks/rules-of-hooks': 'off' } },
  globalIgnores(['.next/**', 'ui-tests/out/**', 'next-env.d.ts']),
]);
