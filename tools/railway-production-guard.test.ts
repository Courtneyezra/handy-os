/**
 * Intent: no agent reads or changes an environment's Railway variables without a person's yes. The
 * project's PreToolUse hook (.claude/settings.json) answers "ask" for a Railway command that reaches
 * variables, the Railway connection's variable actions called from a shell, the Railway sign-in
 * file and its API, wherever the command hides it, and lets staging
 * calls that name their environment and every log read go on. docs/deploy.md, "Production's keys
 * need a person's yes", states the rule. It also answers "ask" for a call that would create, change
 * or remove a public domain, staging named or not, and lets the listing that only reads go on
 * (docs/staging.md, "Find the web address and check readiness").
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ACCOUNT,
  CONNECTION,
  CONNECTION_DOMAIN,
  DOMAIN,
  SIGN_IN,
  VARIABLES,
  decide,
} from '../.claude/hooks/railway-production-guard.mjs';

const root = join(import.meta.dirname, '..');
const HOOK = join(root, '.claude/hooks/railway-production-guard.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'railway-guard-'));
const home = join(scratch, 'home');
const project = join(home, 'project');
mkdirSync(project, { recursive: true });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const bash = (command: string) => decide({ tool_name: 'Bash', cwd: project, tool_input: { command } }, home);

describe('a Railway command that reaches variables waits for a yes', () => {
  it.each([
    'railway variables',
    'railway variable list --service api --kv',
    'railway vars --set KEY=value -e production',
    'railway run -e production -- node script.mjs',
    'railway run -- node script.mjs',
    'railway shell',
    'railway ssh --service api --environment production',
    'railway connect -e production',
    'railway up --service api',
    'railway config plan --file deploy/railway/production/railway.ts',
    'railway config pull --include-variables',
    'railway environment config --json',
    'railway bucket credentials',
    '/opt/tools/railway variables',
    'npx -y @railway/cli variables',
  ])('%s', (command) => {
    expect(bash(command)).toBe(VARIABLES);
  });

  it.each([
    ['after another command', 'cd deploy && railway variables --kv'],
    ['in a pipe', 'railway variables --kv | grep STRIPE'],
    ['in a substitution', 'KEY=$(railway variables --kv)'],
    ['in backticks', 'echo `railway run env`'],
    ['in a substitution in quotes', 'echo "$(railway run env)"'],
    ['behind a variable and a time limit', 'FOO=1 timeout 30 railway vars'],
    ['behind the load line', 'infinitary-load-axi run --processors 1 --memory-mib 100 -- railway variables'],
    ['in a shell given code', 'bash -lc "railway variables -s api"'],
    ['in Python given code', `python3 -c "import subprocess; subprocess.run(['railway', 'variables'])"`],
    ['in Node given code', `node -e "require('child_process').execSync('railway run env')"`],
    [
      'in a Python here-document',
      "python3 - <<'EOF'\nimport os\nx = 1 << 2\nos.system('railway run env')\nEOF",
    ],
    ['in a script the command writes and runs', "cat > run.sh <<'EOF'\nrailway variables\nEOF\nbash run.sh"],
    ['inside a staging run', 'railway run -e staging -- railway variables -e production'],
  ])('%s', (_where, command) => {
    expect(bash(command)).toBe(VARIABLES);
  });

  it('in a script the command runs', () => {
    writeFileSync(join(project, 'keys.sh'), '#!/bin/sh\nset -e\nrailway variables --service api --kv\n');
    writeFileSync(join(project, 'keys.py'), 'import subprocess\nsubprocess.run(["railway", "run", "env"])\n');
    expect(bash('bash keys.sh')).toBe(VARIABLES);
    expect(bash('./keys.sh')).toBe(VARIABLES);
    expect(bash('python3 keys.py')).toBe(VARIABLES);
    // Reading a script is not running it.
    expect(bash('cat keys.sh keys.py')).toBeUndefined();
  });

  it.each([
    ['a staging environment beside a production word', 'railway variables -e staging -p handy-os-production'],
    [
      'a staging environment against the production file',
      'railway config plan --file deploy/railway/production/railway.ts --environment staging',
    ],
    ['two environments', 'railway variables -e staging -e production'],
  ])('naming staging does not pass %s', (_what, command) => {
    expect(bash(command)).toBe(VARIABLES);
  });

  it.each(['railway api', 'railway mcp', 'railway agent -e staging', 'railway code'])(
    '%s acts for the whole account, staging named or not',
    (command) => {
      expect(bash(command)).toBe(ACCOUNT);
    },
  );
});

describe("the Railway connection's variable actions wait for a yes", () => {
  const connection = (action: string, input: string) =>
    bash(`infinitary-integrations-axi call Railway ${action} '${input}' --reason 'a check'`);

  it.each([
    ['list_variables', '{"environment_id":"production","service_id":"api"}'],
    ['list_variables', '{}'],
    ['set_variables', '{"environment_id":"production","variables":{"KEY":"value"}}'],
    ['add_reference_variable', '{"environment_id":"production","variables":[]}'],
    ['list_variables', '{"environment_id":"staging","project_id":"handy-os-production"}'],
    ['list_variables', 'not json'],
  ])('%s %s', (action, input) => {
    expect(connection(action, input)).toBe(CONNECTION);
  });

  it('a staging call that names its environment, and the actions that read no keys, go on', () => {
    expect(
      connection('list_variables', '{"environment_id":"staging","service_id":"worker"}'),
    ).toBeUndefined();
    expect(connection('get_logs', '{"environment_id":"production","service_id":"api"}')).toBeUndefined();
    expect(connection('list_deployments', '{"environment_id":"production"}')).toBeUndefined();
    expect(bash('infinitary-integrations-axi show Railway')).toBeUndefined();
  });
});

describe('a call that would create, change or remove a public domain waits for a yes', () => {
  it.each([
    // With no subcommand it creates a domain on a service that has none.
    'railway domain',
    'railway domain --service api',
    'railway domain -s worker --environment staging',
    'railway domain --service api --environment staging --json',
    'railway domain example.invalid --port 3000 -s web -e staging',
    'railway domain delete web-staging.invalid --yes -e staging',
    'railway domain rm web-staging.invalid',
    'railway domain update web-staging.invalid --port 8080',
    'railway domain certificate retry example.invalid',
    'cd deploy && railway domain -s api',
    'URL=$(railway domain --service api --json)',
    'bash -c "railway domain -s api"',
  ])('%s', (command) => {
    expect(bash(command)).toBe(DOMAIN);
  });

  it.each([
    ['generate_domain', '{"environment_id":"staging","service_id":"api"}'],
    ['update_domain', '{"environment_id":"staging","domain":"web-staging.invalid","target_port":8080}'],
    ['delete_domain', '{"environment_id":"staging","domain":"web-staging.invalid"}'],
    ['create_tcp_proxy', '{"environment_id":"staging","service_id":"worker","application_port":3001}'],
    ['remove_tcp_proxy', '{"environment_id":"staging","proxy":"5432"}'],
  ])("the connection's %s", (action, input) => {
    expect(bash(`infinitary-integrations-axi call Railway ${action} '${input}' --reason 'a check'`)).toBe(
      CONNECTION_DOMAIN,
    );
  });

  it.each([
    'railway domain list --service web --environment staging --json',
    'railway domain ls -s api -e staging',
    'railway domain status web-staging.invalid',
    'railway domain --help',
    'railway domain list --help',
    'pnpm staging:ready',
  ])('%s, which only reads, goes on', (command) => {
    expect(bash(command)).toBeUndefined();
  });

  it('the staging readiness script, which the hook reads before it runs, goes on', () => {
    const run = (command: string, cwd: string) =>
      decide({ tool_name: 'Bash', cwd, tool_input: { command } }, home);
    expect(run('node tools/staging-ready.mjs', root)).toBeUndefined();
    expect(run('node tools/staging-ready.mjs --project project-1', root)).toBeUndefined();
    const copy = join(project, 'staging-ready.mjs');
    writeFileSync(
      copy,
      `${readFileSync(join(root, 'tools/staging-ready.mjs'), 'utf8')}\n// railway domain -s api\n`,
    );
    expect(run('node staging-ready.mjs', project)).toBe(DOMAIN);
  });
});

describe('the Railway sign-in and its API wait for a yes', () => {
  it.each([
    'cat ~/.railway/config.json',
    'jq .user.token "$HOME/.railway/config.json"',
    `cat ${join(home, '.railway', 'config.json')}`,
    'cd ~ && cat .railway/config.json',
    'curl -s https://backboard.railway.com/graphql/v2 -d @query.json',
  ])('%s', (command) => {
    expect(bash(command)).toBe(SIGN_IN);
  });

  it('reading the sign-in file, or searching the folders that hold it', () => {
    const call = (tool_name: string, tool_input: object) =>
      decide({ tool_name, cwd: project, tool_input }, home);
    expect(call('Read', { file_path: join(home, '.railway', 'config.json') })).toBe(SIGN_IN);
    expect(call('Read', { file_path: '~/.railway/config.json' })).toBe(SIGN_IN);
    expect(call('Grep', { pattern: 'token', path: home })).toBe(SIGN_IN);
    expect(call('Grep', { pattern: 'token', path: '/' })).toBe(SIGN_IN);
    expect(call('Grep', { pattern: 'token', path: join(home, '.railway') })).toBe(SIGN_IN);
  });

  it("a project's own .railway folder and a search inside the project go on", () => {
    const call = (tool_name: string, tool_input: object) =>
      decide({ tool_name, cwd: project, tool_input }, home);
    expect(call('Read', { file_path: join(project, '.railway', 'railway.ts') })).toBeUndefined();
    expect(call('Grep', { pattern: 'token', path: project })).toBeUndefined();
    expect(call('Grep', { pattern: 'token' })).toBeUndefined();
  });
});

describe('everything else goes on', () => {
  it.each([
    'railway variables -e staging -s worker --kv',
    'railway variables --environment=staging',
    'railway run -e staging -s worker -- node check.mjs',
    'railway config plan --file deploy/railway/staging/railway.ts --environment staging',
    'echo "$(railway run -e staging env)"',
    'railway logs --environment production --service api --lines 100',
    'railway deployment list --json',
    'railway status',
    'railway whoami',
    'railway link',
    'railway environment staging',
    'railway config migrate status',
    'railway bucket list',
    'railway variables --help',
    'grep -n "railway run" docs/deploy.md',
    'rg "railway (variables|run)" docs',
    'ls deploy/railway',
    'git commit -m "docs: say railway variables waits for a yes"',
    "git commit -F - <<'EOF'\ndocs: `railway variables` waits for a yes\nEOF",
    `gh pr create --title t --body "$(cat <<'EOF'\nrailway run waits for a yes\nEOF\n)"`,
    'node tools/errors/sweep.mjs plan --dir /tmp/sweep',
    'pnpm test tools/railway-production-guard.test.ts',
  ])('%s', (command) => {
    expect(bash(command)).toBeUndefined();
  });
});

describe('the hook as the project runs it', () => {
  const settings = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8'));
  const [entry] = settings.hooks.PreToolUse;
  const run = (input: string) =>
    spawnSync('sh', ['-c', entry.hooks[0].command], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
  const call = (tool_name: string, tool_input: object) =>
    JSON.stringify({ hook_event_name: 'PreToolUse', cwd: project, tool_name, tool_input });

  it('covers the calls that run a command, read a file or search', () => {
    const matcher = new RegExp(`^(?:${entry.matcher})$`);
    for (const tool of ['Bash', 'Monitor', 'Read', 'Grep']) expect(matcher.test(tool)).toBe(true);
    expect(matcher.test('Edit')).toBe(false);
  });

  it('answers ask, with its reason, for a held call', () => {
    const answer = run(call('Bash', { command: 'railway variables --kv' }));
    expect(answer.status).toBe(0);
    expect(JSON.parse(answer.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: VARIABLES,
      },
    });
  });

  it('says nothing for a call that goes on', () => {
    const answer = run(call('Bash', { command: 'railway logs --environment production' }));
    expect(answer.status).toBe(0);
    expect(answer.stdout).toBe('');
  });

  it('holds an input it cannot read only when it mentions Railway', () => {
    expect(JSON.parse(run('{ not json railway').stdout).hookSpecificOutput.permissionDecision).toBe('ask');
    expect(run('{ not json').stdout).toBe('');
  });

  it('runs on its own, as a kept copy of the one file does', () => {
    const copy = join(scratch, 'kept-copy.mjs');
    writeFileSync(copy, readFileSync(HOOK));
    const answer = spawnSync(process.execPath, [copy], {
      input: call('Bash', { command: 'railway shell' }),
      encoding: 'utf8',
    });
    expect(JSON.parse(answer.stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  });
});
