import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

// The image's Node knows English only (Alpine's ICU data) and writes any other locale as American English (#353)
const english = ["[callee.object.name='Intl']", '[callee.property.name=/^toLocale/]'].map((what) => ({
  selector: `${what}[arguments.0.value][arguments.0.value!=/^en/]`,
  message: 'On the server Node knows English locales only: use one, and formatToParts() to read a date.',
}));
// Every wait has the same sign (#419): "Loading…" as it is, or in a condition
const waiting = ['JSXText', 'JSXExpressionContainer Literal'].map((what) => ({
  selector: `${what}[value=/^\\s*(Still )?[A-Za-z]+ing\\b[^]*(…|[.]{3})\\s*$/]:not(JSXElement[openingElement.name.name=/^(Waiting|Busy|Shapes)$/] *)`,
  message: 'Somebody waits here: this goes into <Waiting>, into <Busy> in a button, or <Shapes> where a list will be (app/components/Waiting.tsx).',
}));

export default defineConfig([
  ...nextVitals,
  // Playwright's fixtures have a function called `use`
  { files: ['ui-tests/**'], rules: { 'react-hooks/rules-of-hooks': 'off' } },
  { files: ['lib/**'], rules: { 'no-restricted-syntax': ['error', ...english] } },
  { files: ['app/**'], rules: { 'no-restricted-syntax': ['error', ...english, ...waiting] } },
  globalIgnores(['.next/**', 'ui-tests/out/**', 'next-env.d.ts']),
]);
