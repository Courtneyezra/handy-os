import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { boundaries } from './tools/eslint/boundaries.mjs';

const EVENT_PATH = 'packages/db/src/events.ts';
const GATES = ['packages/comms/src/gate.ts', 'packages/comms/src/providers/**/*.ts'];
const PUSH_DOOR = 'packages/comms/src/call-alert.ts';
const PRICE_WRITER = 'packages/quoting/src/price-writer.ts';
const LEDGER_WRITER = 'packages/money/src/ledger.ts';
const SEED = 'packages/db/src/seed.ts';
const SETTINGS_WRITER = 'packages/db/src/settings.ts';
const EFFECT_WRITER = 'packages/db/src/effect-intents.ts';
const BOOKING_EVENT_WRITER = 'packages/scheduling/src/booking-events.ts';

/** A call of `.insert(table)` or `.update(table)` on one of the named tables, however the table is reached. */
const writeTo = (methods, tables) =>
  `CallExpression[callee.property.name=/^(${methods})$/]:matches([arguments.0.name=/^(${tables})$/], [arguments.0.property.name=/^(${tables})$/])`;

const ONE_EVENT_PATH = {
  selector: writeTo('insert', 'events|eventOutbox'),
  message:
    'The event record is written only by appendEvent (@handy-os/db). Call it instead of inserting an event.',
};
// The one gate: only the outbound gate puts a message on a provider's wire.
const ONE_GATE = {
  selector: 'CallExpression[callee.property.name=/^(sendWhatsApp|sendSms|sendEmail)$/]',
  message:
    'A message leaves only through the outbound gate (sendMessage in @handy-os/comms). Call it instead of a provider.',
};
// A push to staff devices leaves only through the call alert, as a message leaves only through the gate.
const ONE_PUSH_DOOR = {
  selector: 'CallExpression[callee.property.name="sendPush"]',
  message:
    'A push notification leaves only through the office alerts (sendCallAlert and sendBalanceAlert in @handy-os/comms). Call one of them instead of a provider.',
};
const ONE_PRICE_WRITER = {
  selector: writeTo('insert|update', 'quoteVersions|quoteLines|quoteLineMaterials|estimateAdjustments'),
  message:
    'A price is written only by the one price writer (packages/quoting/src/price-writer.ts). Call draftQuote, approveOrEditQuote, decideHeldQuote, decideQuoteLines or recordImportedQuote instead of writing a quote row.',
};

// The one settings writer: only writeSetting changes a setting or adds to its history.
const ONE_SETTINGS_WRITER = {
  selector: writeTo('insert|update', 'settings|settingVersions'),
  message:
    "A setting is written only by the one settings writer (writeSetting in @handy-os/db). Call it, or the owning package's setter, instead of writing a settings row.",
};

// The one effect key: only the effect-intents file records or moves an outside effect.
const ONE_EFFECT_WRITER = {
  selector: writeTo('insert|update', 'effectIntents'),
  message:
    'An outside effect is recorded and moved only by the one effect key (packages/db/src/effect-intents.ts). Call recordEffect, claimEffect or settleEffect instead of writing an effect row.',
};

// The one booking-event door: the four events that move a handyman's day are appended only by the scheduling
// helper that queues the lone-pay recheck with them.
const ONE_BOOKING_EVENT = {
  selector:
    "CallExpression[callee.name='appendEvent'] > ObjectExpression > Property[key.name='type'][value.value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]",
  message:
    'A booking confirmed, moved, handyman_changed or released event is written only by appendBookingEvent (@handy-os/scheduling), which queues the lone-pay recheck in the same transaction.',
};

// The same door, read through a held event: an event object built in a name, or handed to a writer such as the
// seed's `record`, still names its type, and a type of these four in a `type` property or a `record` call is the
// event itself wherever it is appended. The seed's own calls are exempt (below); a seeded database runs no worker.
const ONE_BOOKING_EVENT_UNREADABLE = [
  {
    selector:
      "ObjectExpression:not(CallExpression[callee.name='appendBookingEvent'] > ObjectExpression):has(> Property[key.name='idempotencyKey']) > Property[key.name='type'][value.value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]",
    message:
      'A booking confirmed, moved, handyman_changed or released event is written only by appendBookingEvent (@handy-os/scheduling), whether its object is written in the call or held in a name.',
  },
  {
    selector:
      "Program:has(Literal[value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]) CallExpression[callee.name='appendEvent'][arguments.1.type!='ObjectExpression'], Program:has(Literal[value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]) CallExpression[callee.name='appendEvent'] > ObjectExpression > SpreadElement, Program:has(Literal[value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]) CallExpression[callee.name='appendEvent'] > ObjectExpression > Property[key.name='type'][value.type=/^(Identifier|MemberExpression|TemplateLiteral|CallExpression)$/]",
    message:
      'An event is appended with its type written in the call, as a plain object: in a file that names one of the four booking events, a type held in a name, a spread or a held object could be one of them, which only appendBookingEvent (@handy-os/scheduling) may write.',
  },
  {
    selector:
      'CallExpression[callee.name=/^(record|append)$/] > Literal:first-child[value=/^booking\\.(confirmed|moved|handyman_changed|released)$/]',
    message:
      'A booking confirmed, moved, handyman_changed or released event is written only by appendBookingEvent (@handy-os/scheduling), never through another writer.',
  },
];

// The one ledger: only postEntry writes a ledger entry or a posting.
const ONE_LEDGER = {
  selector: writeTo('insert', 'ledgerEntries|ledgerPostings'),
  message:
    'Money moves only as postings written by postEntry (@handy-os/money). Call it instead of inserting into the ledger.',
};

// Pricing accepts only the typed commercial projection of confirmed operational facts (4 Nov 2026).
// Raw readings, presentation bands and proxy-bearing signals stay outside the pricing boundary. The one
// exception is packages/quoting/src/customer-price.ts (HAO-611 piece 12), which reads three closed picture
// words for the customer price cell; it imports none of the fenced names below, and its test holds the inputs.
const PRICE_SIDE = [
  'packages/quoting/src/**/*.ts',
  'apps/worker/src/quote-*.ts',
  'apps/api/src/quote-*.ts',
  'packages/domain/src/{cost-buckets,deposit,envelope,flex,flex-choice,guardrails,materials,money,pay,price-factors,price-lock,quote-diff,rate-card,service-options,time-allowance,vat}.ts',
];
const CUSTOMER_CONTEXT_NAMES = [
  'readCustomerContext',
  'CUSTOMER_CONTEXT_RULES',
  'contextArm',
  'contextBand',
  'protectedDetailIn',
  'AxisReading',
  'ContextBand',
  'ContextEvidence',
  'ContextRule',
  'CustomerContextReading',
  'CustomerContextRules',
  'CONTEXT_PROPERTY',
  'CONTEXT_NEED',
  'CONTEXT_SIGNAL_KINDS',
  'SAID_CONTEXT_SIGNAL_KINDS',
  'OBSERVED_CONTEXT_SIGNAL_KINDS',
  'ContextProperty',
  'ContextNeed',
  'ContextSignalKind',
  'CustomerContextView',
  'ContextReadPayload',
  'CustomerContextBlock',
  'ContextSignal',
  'ContextReadingRecord',
  'readCaseContext',
  'recordSaidContext',
  'observedContextSignals',
  'customerContextView',
  'markCustomerContext',
];
const ONLY_COMMERCIAL_PROJECTION_ON_PRICE = {
  paths: ['@handy-os/contracts', '@handy-os/domain', '@handy-os/desk'].map((name) => ({
    name,
    importNames: CUSTOMER_CONTEXT_NAMES,
    message:
      'Pricing accepts only the typed commercial projection; raw customer context and protected/proxy signals are forbidden.',
  })),
  patterns: [
    {
      group: ['**/customer-context', '**/customer-context.ts', '**/context-marks', '**/context-marks.ts'],
      message: 'Pricing accepts only the typed commercial projection, never raw customer context.',
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'packages/db/migrations/**',
      'docs/design-system/**',
      // Third-party skills, copied unchanged (skills-lock.json).
      '.claude/skills/**',
      'playwright-report/**',
      'photos/**',
      'test-results/**',
      'eval-results/**',
    ],
  },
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
  // Five of the one-path rules are held here, as syntax the lint refuses outside the one file that
  // may use it. `no-restricted-syntax` is one rule with one list, so each block below states the
  // whole list that applies to its files.
  {
    files: ['**/*.ts', '**/*.tsx'],
    ignores: [
      EVENT_PATH,
      ...GATES,
      PUSH_DOOR,
      PRICE_WRITER,
      LEDGER_WRITER,
      SEED,
      SETTINGS_WRITER,
      BOOKING_EVENT_WRITER,
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The call alert hands a push to the provider, and nothing else may.
    files: [PUSH_DOOR],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The one event path: only appendEvent writes the event record or its outbox.
    files: [EVENT_PATH],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The outbound gate asks the providers, and the adapters are the providers.
    files: GATES,
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The one price writer.
    files: [PRICE_WRITER],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // postEntry's own file writes the ledger.
    files: [LEDGER_WRITER],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The synthetic seed puts a quote and a ledger entry in every test database. The database holds
    // its ledger entry to the same rules (a balanced, append-only entry). It records its booking events through
    // its own `record`, which holds the type in a name: a seeded database runs no worker, so it queues no recheck,
    // and the seed may not import the scheduling package (db sits below it).
    files: [SEED],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_SETTINGS_WRITER,
      ],
    },
  },
  {
    // writeSetting's own file writes a setting and its history.
    files: [SETTINGS_WRITER],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    // The one effect key's own file records and moves an outside effect.
    files: [EFFECT_WRITER],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_BOOKING_EVENT,
        ...ONE_BOOKING_EVENT_UNREADABLE,
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
      ],
    },
  },
  {
    // The booking-event door's own file appends the four events.
    files: [BOOKING_EVENT_WRITER],
    rules: {
      'no-restricted-syntax': [
        'error',
        ONE_EVENT_PATH,
        ONE_GATE,
        ONE_PUSH_DOOR,
        ONE_PRICE_WRITER,
        ONE_LEDGER,
        ONE_SETTINGS_WRITER,
        ONE_EFFECT_WRITER,
      ],
    },
  },
  {
    files: PRICE_SIDE,
    ignores: ['**/*.test.ts'],
    rules: { 'no-restricted-imports': ['error', ONLY_COMMERCIAL_PROJECTION_ON_PRICE] },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
);
