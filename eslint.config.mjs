import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { boundaries } from './tools/eslint/boundaries.mjs';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', 'packages/db/migrations/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { handy: { rules: { boundaries } } },
    rules: {
      // The module map: boundaries.config.mjs.
      'handy/boundaries': 'error',
      // A dropped promise in a transaction is a write that may never have happened.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    // The one event path: only appendEvent writes the event record or its outbox.
    files: ['**/*.ts'],
    ignores: ['packages/db/src/events.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='insert']:matches([arguments.0.name=/^(events|eventOutbox)$/], [arguments.0.property.name=/^(events|eventOutbox)$/])",
          message:
            'The event record is written only by appendEvent (@handy-os/db). Call it instead of inserting an event.',
        },
      ],
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
);
