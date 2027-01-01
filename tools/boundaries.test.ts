/**
 * The module map holds: every package is on it, no package.json declares a dependency the map
 * forbids, and the lint rule refuses each kind of import the map rules out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it, vi } from 'vitest';
import { PACKAGES, SCOPE } from '../boundaries.config.mjs';
import { checkImport, ROOT } from './eslint/boundaries.mjs';

// The lint tests build the type-aware ESLint program from cold: seconds alone, far longer when the
// whole suite runs at once.
vi.setConfig({ testTimeout: 120_000 });

const at = (file: string) => path.join(ROOT, file);
const names = Object.keys(PACKAGES);

describe('the module map', () => {
  it('has an entry for every package directory, and a directory for every entry', () => {
    const onDisk = ['apps', 'packages'].flatMap((group) =>
      fs
        .readdirSync(at(group), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => `${group}/${d.name}`),
    );
    expect(onDisk.sort()).toEqual(names.map((n) => PACKAGES[n]!.dir).sort());
  });

  it('names each package after its entry, and allows only packages that exist', () => {
    for (const name of names) {
      const manifest = JSON.parse(fs.readFileSync(at(`${PACKAGES[name]!.dir}/package.json`), 'utf8'));
      expect(manifest.name).toBe(`${SCOPE}/${name}`);
      for (const allowed of PACKAGES[name]!.mayImport)
        expect(names, `${name} may import ${allowed}`).toContain(allowed);
      expect(PACKAGES[name]!.mayImport, `${name} may not import itself`).not.toContain(name);
    }
  });

  it('no package.json declares a workspace dependency its entry does not allow', () => {
    for (const name of names) {
      const manifest = JSON.parse(fs.readFileSync(at(`${PACKAGES[name]!.dir}/package.json`), 'utf8'));
      const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
        .filter((d) => d.startsWith(`${SCOPE}/`))
        .map((d) => d.slice(SCOPE.length + 1));
      for (const dep of declared)
        expect(PACKAGES[name]!.mayImport, `${name} depends on ${dep}`).toContain(dep);
    }
  });

  it('keeps the rules the plan names', () => {
    expect(PACKAGES.domain!.mayImport).toEqual([]);
    expect(PACKAGES.domain!.noNodeBuiltins).toBe(true);
    expect(PACKAGES.contracts!.mayImport).toEqual([]);
    expect(PACKAGES.agents!.mayImport).not.toContain('db');
    for (const app of ['web', 'api', 'worker']) {
      for (const other of ['web', 'api', 'worker']) expect(PACKAGES[app]!.mayImport).not.toContain(other);
    }
  });
});

describe('the boundary rule', () => {
  it('lets a package import what its entry allows, through the declared exports', () => {
    expect(checkImport(at('packages/identity/src/roles.ts'), '@handy-os/db')).toBeNull();
    expect(checkImport(at('packages/identity/src/roles.test.ts'), '@handy-os/db/testing')).toBeNull();
    expect(checkImport(at('packages/identity/src/roles.ts'), './permissions')).toBeNull();
    expect(checkImport(at('packages/db/src/schema.ts'), 'drizzle-orm/pg-core')).toBeNull();
    expect(checkImport(at('apps/api/src/index.ts'), '@handy-os/identity')).toBeNull();
    expect(checkImport(at('tools/boundaries.test.ts'), '../boundaries.config.mjs')).toBeNull();
  });

  it('refuses a package its entry does not allow', () => {
    expect(checkImport(at('packages/agents/src/index.ts'), '@handy-os/db')).toMatch(
      /agents may not import @handy-os\/db/,
    );
    expect(checkImport(at('packages/domain/src/index.ts'), '@handy-os/contracts')).toMatch(
      /It may import: nothing/,
    );
    expect(checkImport(at('packages/contracts/src/index.ts'), '@handy-os/db')).toMatch(/may not import/);
    expect(checkImport(at('packages/db/src/index.ts'), '@handy-os/identity')).toMatch(/may not import/);
    expect(checkImport(at('apps/api/src/index.ts'), '@handy-os/worker')).toMatch(
      /api may not import @handy-os\/worker/,
    );
    expect(checkImport(at('apps/web/src/index.ts'), '@handy-os/db')).toMatch(/may not import/);
    expect(checkImport(at('packages/identity/src/index.ts'), '@handy-os/nonsense')).toMatch(
      /not a workspace package/,
    );
  });

  it('refuses a path that reaches inside another package, by name or by climbing out', () => {
    expect(checkImport(at('packages/identity/src/roles.ts'), '@handy-os/db/src/schema')).toMatch(
      /reaches inside @handy-os\/db/,
    );
    expect(checkImport(at('packages/identity/src/roles.ts'), '../../db/src/schema')).toMatch(
      /leaves packages\/identity/,
    );
    expect(checkImport(at('packages/identity/src/roles.ts'), '../../../boundaries.config.mjs')).toMatch(
      /leaves packages\/identity/,
    );
  });

  it('refuses a node builtin in the package that does no IO', () => {
    expect(checkImport(at('packages/domain/src/price.ts'), 'node:fs')).toMatch(/does no IO/);
    expect(checkImport(at('packages/domain/src/price.ts'), 'fs')).toMatch(/does no IO/);
    expect(checkImport(at('packages/evals/src/spend-guard.ts'), 'node:fs')).toBeNull();
  });

  it('is what `pnpm lint` runs: the repository’s own ESLint config reports a forbidden import as an error', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (file: string, code: string) => {
      const [result] = await eslint.lintText(code, { filePath: at(file) });
      return (result?.messages ?? [])
        .filter((m) => m.ruleId === 'handy/boundaries')
        .map((m) => `${m.severity}: ${m.message}`);
    };
    const refused = await lint(
      'packages/agents/src/index.ts',
      `import { schema } from '@handy-os/db';\nexport * from '@handy-os/desk/src/inbox';\nexport const load = () => import('../../money/src/ledger');\nexport { schema };\n`,
    );
    expect(refused).toHaveLength(3);
    expect(refused[0]).toMatch(/^2: @handy-os\/agents may not import @handy-os\/db/);
    expect(refused[1]).toMatch(/reaches inside @handy-os\/desk/);
    expect(refused[2]).toMatch(/leaves packages\/agents/);
    expect(await lint('packages/agents/src/index.ts', `export * from '@handy-os/desk';\n`)).toEqual([]);
  }, 180_000);
});

describe('the one event path', () => {
  it('lint refuses an insert into the event record anywhere but appendEvent\u2019s own file', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const code = `import { schema, type BusinessScope } from '@handy-os/db';\nexport const stray = (scope: BusinessScope) => scope.tx.insert(schema.events).values([]);\n`;
    const [elsewhere] = await eslint.lintText(code, { filePath: at('packages/identity/src/roles.ts') });
    expect(elsewhere?.messages.map((m) => m.message)).toEqual([
      expect.stringMatching(/written only by appendEvent/),
    ]);
    const own = fs.readFileSync(at('packages/db/src/events.ts'), 'utf8');
    const [inPlace] = await eslint.lintText(own, { filePath: at('packages/db/src/events.ts') });
    expect(inPlace?.messages).toEqual([]);
  }, 180_000);
});

// Intent: HAO-1783, the effect key has one writer; the lint must refuse a stray write, or the rule is not there.
describe('the one effect key', () => {
  it('lint refuses an insert or update of effect_intents anywhere but effect-intents.ts', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const code = `import { schema, type BusinessScope } from '@handy-os/db';\nexport const stray = (scope: BusinessScope) => scope.tx.update(schema.effectIntents).set({ state: 'confirmed' });\nexport const more = (scope: BusinessScope) => scope.tx.insert(schema.effectIntents).values([]);\n`;
    const [elsewhere] = await eslint.lintText(code, { filePath: at('packages/identity/src/roles.ts') });
    expect(elsewhere?.messages.map((m) => m.message)).toEqual([
      expect.stringMatching(/one effect key/),
      expect.stringMatching(/one effect key/),
    ]);
    const own = fs.readFileSync(at('packages/db/src/effect-intents.ts'), 'utf8');
    const [inPlace] = await eslint.lintText(own, { filePath: at('packages/db/src/effect-intents.ts') });
    expect(inPlace?.messages).toEqual([]);
  }, 180_000);
});

describe('the one gate', () => {
  it('lint refuses a call to a provider\u2019s wire anywhere but the outbound gate and the adapters', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const code = `import type { Providers } from '@handy-os/comms';\nexport const stray = (p: Providers) => [\n  p.messaging.sendSms({ from: '', to: '', body: '' }),\n  p.messaging.sendWhatsApp({ from: '', to: '', body: '' }),\n  p.email.sendEmail({ from: '', to: '', subject: '', text: '' }),\n];\n`;
    for (const file of [
      'packages/desk/src/index.ts',
      'apps/api/src/webhooks.ts',
      'packages/comms/src/inbound.ts',
    ]) {
      const [elsewhere] = await eslint.lintText(code, { filePath: at(file) });
      expect(
        elsewhere?.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message),
        file,
      ).toEqual(Array.from({ length: 3 }, () => expect.stringMatching(/only through the outbound gate/)));
    }
    for (const file of ['packages/comms/src/gate.ts', 'packages/db/src/events.ts']) {
      const own = fs.readFileSync(at(file), 'utf8');
      const [inPlace] = await eslint.lintText(own, { filePath: at(file) });
      expect(inPlace?.messages, file).toEqual([]);
    }
    // The gate's own file is still held to the one event path.
    const [gate] = await eslint.lintText(
      `import { schema, type BusinessScope } from '@handy-os/db';\nexport const stray = (scope: BusinessScope) => scope.tx.insert(schema.events).values([]);\n`,
      { filePath: at('packages/comms/src/gate.ts') },
    );
    expect(gate?.messages.map((m) => m.message)).toEqual([
      expect.stringMatching(/written only by appendEvent/),
    ]);
  }, 180_000);
});

describe('the one price writer', () => {
  it('lint refuses a write to the quote tables anywhere but the price writer\u2019s own file', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const code = [
      `import { schema, type BusinessScope } from '@handy-os/db';`,
      `const { quoteLines } = schema;`,
      `export const typed = (scope: BusinessScope) => scope.tx.update(quoteLines).set({ labourPence: 1 });`,
      `export const stray = (scope: BusinessScope) => scope.tx.insert(schema.quoteVersions).values([]);`,
      `export const material = (scope: BusinessScope) => scope.tx.insert(schema.quoteLineMaterials).values([]);`,
      `export const read = (scope: BusinessScope) => scope.tx.select().from(schema.quoteLines);`,
      ``,
    ].join('\n');
    for (const file of [
      'packages/quoting/src/quotes.ts',
      'packages/desk/src/index.ts',
      'apps/api/src/index.ts',
    ]) {
      const [elsewhere] = await eslint.lintText(code, { filePath: at(file) });
      const refused = (elsewhere?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax');
      expect(
        refused.map((m) => m.line),
        file,
      ).toEqual([3, 4, 5]);
      for (const m of refused) expect(m.message).toMatch(/written only by the one price writer/);
    }
    for (const file of ['packages/quoting/src/price-writer.ts', 'packages/db/src/events.ts']) {
      const own = fs.readFileSync(at(file), 'utf8');
      const [inPlace] = await eslint.lintText(own, { filePath: at(file) });
      expect(inPlace?.messages, file).toEqual([]);
    }
    // The price writer still may not write the event record: the two rules hold together.
    const [both] = await eslint.lintText(
      `import { schema, type BusinessScope } from '@handy-os/db';\nexport const stray = (scope: BusinessScope) => scope.tx.insert(schema.events).values([]);\n`,
      { filePath: at('packages/quoting/src/price-writer.ts') },
    );
    expect(both?.messages.map((m) => m.message)).toEqual([
      expect.stringMatching(/written only by appendEvent/),
    ]);
  }, 180_000);
});
