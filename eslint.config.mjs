import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { boundaries } from './tools/eslint/boundaries.mjs';

// The one event path: only appendEvent writes the event record or its outbox.
const EVENT_INSERT = {
  selector:
    "CallExpression[callee.property.name='insert']:matches([arguments.0.name=/^(events|eventOutbox)$/], [arguments.0.property.name=/^(events|eventOutbox)$/])",
  message:
    'The event record is written only by appendEvent (@handy-os/db). Call it instead of inserting an event.',
};

// The one gate: only the outbound gate puts a message on a provider's wire.
const PROVIDER_WIRE = {
  selector: 'CallExpression[callee.property.name=/^(sendWhatsApp|sendSms|sendEmail)$/]',
  message:
    'A message leaves only through the outbound gate (sendMessage in @handy-os/comms). Call it instead of a provider.',
};

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', 'packages/db/migrations/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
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
    // The one event path and the one gate, everywhere but in their own files.
    files: ['**/*.ts', '**/*.tsx'],
    rules: { 'no-restricted-syntax': ['error', EVENT_INSERT, PROVIDER_WIRE] },
  },
  {
    // appendEvent's own file writes the event record.
    files: ['packages/db/src/events.ts'],
    rules: { 'no-restricted-syntax': ['error', PROVIDER_WIRE] },
  },
  {
    // The outbound gate asks the providers, and the adapters are the providers.
    files: ['packages/comms/src/gate.ts', 'packages/comms/src/providers/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', EVENT_INSERT] },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
);
