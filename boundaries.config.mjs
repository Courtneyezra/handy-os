/**
 * The module map and the dependency rule, as data.
 *
 * One entry per workspace package: what it is for and which other workspace packages it may import.
 * The lint rule (tools/eslint/boundaries.mjs) reads this file and fails an import the entry does not
 * allow; tools/boundaries.test.ts fails a package directory that has no entry here, or a
 * package.json that declares a workspace dependency the entry does not allow.
 *
 * The rule (plan section 3.8):
 *   domain      imports nothing: no workspace package and no node builtin (pure rules, no IO)
 *   contracts   imports no workspace package
 *   db          imports contracts only
 *   the service packages (identity, quoting, scheduling, money, comms, desk, compliance) import
 *               domain, db, contracts, and each other through the package root only
 *   agents      imports the service packages' services, never db (never their tables)
 *   telemetry   imports no workspace package; the services, agents, orchestration and the apps may import it
 *   apps        import packages, never each other
 * Every cross-package import goes through the target's declared exports, never a deep path.
 */
export const SCOPE = '@handy-os';

const SERVICES = ['identity', 'quoting', 'scheduling', 'money', 'comms', 'desk', 'compliance'];
const service = (name) => ['domain', 'db', 'contracts', 'telemetry', ...SERVICES.filter((s) => s !== name)];

/** @type {Record<string, { dir: string, about: string, mayImport: string[], noNodeBuiltins?: boolean }>} */
export const PACKAGES = {
  web: {
    dir: 'apps/web',
    about: 'Customer pages, the contractor app and the Handy Desk dashboards (React). Phase 1.',
    mayImport: ['contracts', 'domain', 'ui'],
  },
  website: {
    dir: 'apps/website',
    about:
      'The public website (handyservices.app): plain build-time pages, no sign-in, forms into the desk. Phase 1.',
    mayImport: ['contracts'],
  },
  api: {
    dir: 'apps/api',
    about: 'Typed routes, the auth middleware, webhooks mounted apart with raw bodies and signatures.',
    mayImport: ['contracts', 'domain', 'db', ...SERVICES, 'agents', 'orchestration', 'evals', 'telemetry'],
  },
  worker: {
    dir: 'apps/worker',
    about: 'The only process that consumes the queue and runs clocks, chases and agents.',
    mayImport: ['contracts', 'domain', 'db', ...SERVICES, 'agents', 'orchestration', 'evals', 'telemetry'],
  },
  domain: {
    dir: 'packages/domain',
    about: 'Pure business rules, no IO: pricing engine, slot composition, price lock, fees, pay tiers.',
    mayImport: [],
    noNodeBuiltins: true,
  },
  contracts: {
    dir: 'packages/contracts',
    about: 'zod schemas and closed vocabularies shared by every package: events, roles, settings, ids.',
    mayImport: [],
  },
  db: {
    dir: 'packages/db',
    about: 'Drizzle schema, migrations with a journal, business scoping, the one event path.',
    mayImport: ['contracts'],
  },
  identity: {
    dir: 'packages/identity',
    about: 'Parties, identifiers, consent, roles and permissions, the auth seam.',
    mayImport: service('identity'),
  },
  quoting: {
    dir: 'packages/quoting',
    about: 'Engine orchestration, estimator, quote versions; the one price writer. Phase 1.',
    mayImport: service('quoting'),
  },
  scheduling: {
    dir: 'packages/scheduling',
    about:
      'The one availability resolver and working-hours arithmetic; holds, bookings, and moving a booking when extra work changes it.',
    mayImport: service('scheduling'),
  },
  money: {
    dir: 'packages/money',
    about:
      'The one ledger (double entry), VAT, CIS, invoices, payouts, handyman paperwork. No live provider.',
    mayImport: service('money'),
  },
  comms: {
    dir: 'packages/comms',
    about: 'Channel adapters, templates, window state; the one outbound gate.',
    mayImport: service('comms'),
  },
  desk: {
    dir: 'packages/desk',
    about:
      'The conversation record, the lexicon and guards, held items, human and handyman replies. Phase 1.',
    mayImport: service('desk'),
  },
  compliance: {
    dir: 'packages/compliance',
    about: 'Processors registry, retention, erasure, task-type registry.',
    mayImport: service('compliance'),
  },
  agents: {
    dir: 'packages/agents',
    about:
      'Model layer, router, specialists, tool servers, the turn loop. Uses services, never tables. Phase 1.',
    mayImport: ['contracts', 'domain', 'telemetry', ...SERVICES],
  },
  orchestration: {
    dir: 'packages/orchestration',
    about: 'Matching and the offer chain; objective to task graph, verification, re-planning in phase 4.',
    mayImport: ['contracts', 'domain', 'db', 'telemetry', ...SERVICES, 'agents'],
  },
  evals: {
    dir: 'packages/evals',
    about:
      'The journey catalogue and its schema, the V1 player, the spend guard and run lock, the eval fixtures, graders, suites and the PR gate.',
    mayImport: ['contracts', 'domain'],
  },
  telemetry: {
    dir: 'packages/telemetry',
    about:
      'OpenTelemetry for both processes: the span API the desk and the agents call, the gen_ai attributes of a model call, the collector the eval runners read, and the Node SDK the processes start.',
    mayImport: [],
  },
  ui: {
    dir: 'packages/ui',
    about:
      'Design tokens and the React components for both surfaces: customer pages in navy and amber, the handyman app and the desk in slate and amber.',
    mayImport: [],
  },
};
