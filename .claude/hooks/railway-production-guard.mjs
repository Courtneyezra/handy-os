// Holds an agent's call that would read or change a Railway environment's variables until a person
// says yes (docs/deploy.md, "Production's keys need a person's yes"). It is a PreToolUse hook: it
// reads the call as JSON on standard input and answers "ask", or prints nothing to let the call go
// on. A hook runner may keep and run a copy of this one file, so it imports Node's own modules only.
//
// It also holds a call that would create, change or remove a public domain on a service, since
// staging's API and worker keep none (docs/staging.md, "Find the web address and check readiness").
//
// It reads what a command says, which a determined program can hide; it is a guard against an
// agent reading live keys by accident, not a sandbox.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const VARIABLES =
  "This call can read or change a Railway environment's variables, which hold live keys, so it waits " +
  "for a person's yes. A staging call that names its environment (-e staging) goes ahead without one, " +
  'and Railway logs are never held.';
export const ACCOUNT =
  "This call reaches the whole Railway account, production's variables included, so it waits for a " +
  "person's yes.";
export const CONNECTION =
  "This call reads or changes a Railway environment's variables through the Railway connection, and " +
  "they hold live keys, so it waits for a person's yes. A staging call that names its environment " +
  '("environment_id": "staging") goes ahead without one.';
export const SIGN_IN =
  "This call can read the Railway sign-in, which reads and changes every environment's variables, so " +
  "it waits for a person's yes.";
export const DOMAIN =
  "This call can create, change or remove a public domain on a Railway service, and staging's API and " +
  "worker keep none, so it waits for a person's yes, staging named or not. To find staging's web " +
  'address and check readiness, run pnpm staging:ready, which only lists.';
export const CONNECTION_DOMAIN =
  'This call creates, changes or removes a public domain or proxy through the Railway connection, and ' +
  "staging's API and worker keep none, so it waits for a person's yes. To find staging's web address " +
  'and check readiness, run pnpm staging:ready, which only lists.';

// Railway subcommands that read or change an environment's variables. `true` holds every use of it;
// `only` holds just the second words named, `except` all but those named.
const HELD = new Map([
  ...['variable', 'variables', 'vars', 'var'].map((word) => [word, true]),
  // These run a program, a shell or a container with the environment's variables in it.
  ...['run', 'local', 'shell', 'dev', 'develop', 'ssh', 'connect', 'up'].map((word) => [word, true]),
  // Plan and pull can print values (--show-values, --include-variables); apply changes them.
  ['config', { except: new Set(['migrate', 'partials', 'help']) }],
  ...['environment', 'env'].map((word) => [
    word,
    { only: new Set(['config', 'show', 'info', 'edit', 'update']) },
  ]),
  ...['bucket', 'buckets'].map((word) => [word, { only: new Set(['credentials', 'creds']) }]),
]);
// Railway's domain command creates a public domain on a service that has none when it is given no
// subcommand, or a name, and its other subcommands change or remove one; only these read. On a
// service that already has a domain the create form prints it instead, so it passes for a lookup.
const DOMAIN_READS = new Set(['list', 'ls', 'status', 'help']);
// The Railway connection's actions that read or change variables, called through the integrations
// command-line tool. The connection's own rules may ask as well; this hook cannot read them.
const CONNECTION_ACTIONS = new Set(['list_variables', 'set_variables', 'add_reference_variable']);
// The connection's actions that open a service to the outside or change how. Its generate_domain,
// like the command line's create form, answers with the existing domains on a service that has one.
const CONNECTION_DOMAIN_ACTIONS = new Set([
  'generate_domain',
  'update_domain',
  'delete_domain',
  'create_tcp_proxy',
  'remove_tcp_proxy',
]);
// These act for the whole account, so naming an environment does not narrow them.
const ACCOUNT_WIDE = new Set(['api', 'mcp', 'agent', 'ca', 'code']);
const VALUE_OPTIONS = new Set(['-s', '--service', '-e', '--environment', '-p', '--project']);
// Programs whose first argument is the script they run; `-c` or `-e` after them is code given inline.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const PYTHONS = /^(?:python[0-9.]*|pypy[0-9.]*)$/;
const EVALUATORS = new Set(['node', 'bun', 'deno', 'perl', 'ruby']);
const RUNNERS = new Set([...SHELLS, ...EVALUATORS, 'source', '.', 'tsx', 'ts-node']);
const SCRIPT = /\.(?:sh|bash|zsh|py|mjs|cjs|js|ts|mts|cts|rb|pl)$/;
const SCRIPT_LIMIT = 512 * 1024;
const DEPTH_LIMIT = 8;
const SIGN_IN_FILE = /\.railway\/config\.json|(?:~|\$HOME|\$\{HOME\})\/\.railway\b/;
const SHELL_FILE = /\.(?:sh|bash|zsh)$/;
const SHELL_LINE = /^#!.*\b(?:ba|z|da|k)?sh\b/;
const GRAPHQL = /backboard\.railway\.(?:app|com)/;

const base = (word) => word.slice(word.lastIndexOf('/') + 1);
const isRailway = (word) => /^railway(?:\.exe)?$/.test(base(word)) || word.includes('@railway/cli');
const isRunner = (word) => RUNNERS.has(base(word)) || PYTHONS.test(base(word));

/** Why a Railway call with these words after the program's name is held, or undefined. */
function heldBy(words) {
  const end = words.indexOf('--');
  const own = end < 0 ? words : words.slice(0, end);
  const named = [];
  for (let i = 0; i < own.length; i += 1) {
    const word = own[i];
    if (VALUE_OPTIONS.has(word)) i += 1;
    else if (!word.startsWith('-')) named.push(word);
  }
  const [command, second] = named;
  if (!command || own.includes('-h') || own.includes('--help')) return undefined;
  if (ACCOUNT_WIDE.has(command)) return ACCOUNT;
  if (command === 'domain') return DOMAIN_READS.has(second) ? undefined : DOMAIN;
  const rule = HELD.get(command);
  if (!rule) return undefined;
  if (rule.only && !rule.only.has(second)) return undefined;
  if (rule.except && rule.except.has(second)) return undefined;
  const environments = [];
  for (let i = 0; i < own.length; i += 1) {
    const word = own[i];
    if (word === '-e' || word === '--environment') environments.push(own[i + 1] ?? '');
    else if (word.startsWith('--environment=')) environments.push(word.slice('--environment='.length));
    else if (/^-e[^-]/.test(word)) environments.push(word.slice(2).replace(/^=/, ''));
  }
  const staging = environments.length > 0 && environments.every((name) => name === 'staging');
  return staging && !own.some((word) => /production/i.test(word)) ? undefined : VARIABLES;
}

/** Why a call of the Railway connection's action with this JSON input is held, or undefined. */
function connectionHeld(action, input) {
  if (CONNECTION_DOMAIN_ACTIONS.has(action)) return CONNECTION_DOMAIN;
  if (!CONNECTION_ACTIONS.has(action)) return undefined;
  try {
    const { environment_id: environment, project_id: project } = JSON.parse(input ?? '');
    return environment === 'staging' && !/production/i.test(String(project ?? '')) ? undefined : CONNECTION;
  } catch {
    return CONNECTION;
  }
}

/** The index of the `)` closing the `(` at `open`, quotes taken into account, or the text's end. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') i += 1;
    else if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      i = end < 0 ? text.length : end;
    } else if (c === '(') depth += 1;
    else if (c === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** The text of each `$(...)` and backtick substitution in a run of text. */
function substitutions(text) {
  const found = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '$' && text[i + 1] === '(') {
      const end = closing(text, i + 1);
      found.push(text.slice(i + 2, end));
      i = end;
    } else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      found.push(text.slice(i + 1, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end;
    }
  }
  return found;
}

/**
 * Whether the quoted string opening at `at` is code that runs: inline code for a shell or an
 * interpreter (`bash -c`, `node -e`, `eval`), a here-string, or, in a script, a string handed to a
 * call, a list or an assignment, as in `subprocess.run("...")`.
 */
function isCode(text, at, words, current) {
  let before = at - 1;
  while (before >= 0 && /[rRbBfFuU]/.test(text[before]) && at - before <= 2) before -= 1;
  while (before >= 0 && (text[before] === ' ' || text[before] === '\t')) before -= 1;
  if (before >= 0 && '([{,=:<'.includes(text[before])) return true;
  if (current !== null) return false;
  const last = words.at(-1) ?? '';
  if (last === 'eval') return true;
  const earlier = words.slice(0, -1).map(base);
  if (/^-[a-z]*c$/.test(last) && earlier.some((word) => SHELLS.has(word) || PYTHONS.test(word))) return true;
  return (
    ['-e', '-E', '-p', '--eval', '--print', 'eval'].includes(last) &&
    earlier.some((word) => EVALUATORS.has(word))
  );
}

/**
 * A shell command's simple commands, each as its words with quotes taken off, and the code inside
 * it that runs too: substitutions, and quoted strings `isCode` finds. Line by line, so a stray
 * quote in a script's prose ends at its line.
 */
function lex(text) {
  const segments = [[]];
  const inner = [];
  let word = null;
  const push = () => {
    if (word !== null) segments.at(-1).push(word);
    word = null;
  };
  const split = () => {
    push();
    if (segments.at(-1).length > 0) segments.push([]);
  };
  const lineEnd = (from) => (text.indexOf('\n', from) < 0 ? text.length : text.indexOf('\n', from));
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] !== '\n') word = (word ?? '') + (text[i + 1] ?? '');
      i += 1;
    } else if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      const end = close < 0 || close > lineEnd(i) ? lineEnd(i) : close;
      const body = text.slice(i + 1, end);
      if (isCode(text, i, segments.at(-1), word)) inner.push(body);
      if (c === '"') inner.push(...substitutions(body));
      word = (word ?? '') + body.replace(/\\(.)/g, '$1');
      i = end;
    } else if (c === '`' || (c === '$' && text[i + 1] === '(')) {
      const [from, end] = c === '`' ? [i + 1, text.indexOf('`', i + 1)] : [i + 2, closing(text, i + 1)];
      const stop = end < 0 ? text.length : end;
      inner.push(text.slice(from, stop));
      split();
      i = stop;
    } else if (c === '#' && word === null) {
      i = lineEnd(i) - 1;
    } else if (c === '\n' || ';&|()'.includes(c)) split();
    else if (c === ' ' || c === '\t' || c === '<' || c === '>' || c === '\r') push();
    else word = (word ?? '') + c;
  }
  push();
  return { segments: segments.filter((segment) => segment.length > 0), inner };
}

/**
 * The command with its here-documents taken out, and each body that runs: the whole body when a
 * shell or an interpreter reads it or the file it writes is run later in the command, otherwise
 * only the substitutions of an unquoted delimiter's body. `shell` says whether a body is read as
 * shell, here-documents and all; an interpreter's `a << b` is not one.
 */
function hereDocuments(text) {
  const lines = text.split('\n');
  const kept = [];
  const code = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    kept.push(line);
    for (const match of line.matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g)) {
      const body = [];
      while (i + 1 < lines.length) {
        i += 1;
        const candidate = match[1] ? lines[i].replace(/^\t+/, '') : lines[i];
        if (candidate === match[3]) break;
        body.push(lines[i]);
      }
      const words = line
        .slice(0, match.index)
        .split(/[\s;&|()]+/)
        .map((word) => word.replace(/['"]/g, ''));
      const target = /(?:>|\btee\s+(?:-a\s+)?)\s*(['"]?)([^\s'";&|]+)\1/.exec(line)?.[2];
      const after = lines.slice(i + 1).join('\n');
      const reader = words.find((word) => isRunner(word) || base(word) === 'ssh');
      if (reader)
        code.push({
          text: body.join('\n'),
          shell: !EVALUATORS.has(base(reader)) && !PYTHONS.test(base(reader)),
        });
      else if (target && after.includes(target))
        code.push({ text: body.join('\n'), shell: !SCRIPT.test(target) || SHELL_FILE.test(target) });
      else if (!match[2])
        code.push(...substitutions(body.join('\n')).map((part) => ({ text: part, shell: true })));
    }
  }
  return { rest: kept.join('\n'), code };
}

/** Each list of quoted words that starts with Railway's program, as a script hands one to spawn or subprocess. */
function* railwayLists(text) {
  const list =
    /(['"`])((?:[^'"`\s]*\/)?railway|[^'"`\s]*@railway\/cli[^'"`\s]*)\1\s*,\s*\[?\s*((?:(['"`])[^'"`\n]*\4\s*,?\s*)+)/g;
  for (const match of text.matchAll(list))
    yield [...match[3].matchAll(/(['"`])([^'"`\n]*)\1/g)].map((item) => item[2]);
}

/** The scripts a command runs: a path in a command's first place, or the script a shell or interpreter is given. */
function scriptsRun(segments, where) {
  const found = [];
  for (const words of segments) {
    const first = words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
    if (first?.includes('/')) found.push(first);
    words.forEach((word, i) => {
      if (!isRunner(word)) return;
      const script = words.slice(i + 1).find((next) => !next.startsWith('-') && next !== 'run');
      if (script && script !== '-') found.push(script);
    });
  }
  const files = [];
  for (const name of new Set(found)) {
    const file = path.resolve(where.cwd, name.replace(/^~(?=\/)/, where.home));
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > SCRIPT_LIMIT) continue;
      const text = fs.readFileSync(file, 'utf8');
      // The pattern has no m flag, so only a first line can match it.
      if (SCRIPT.test(file) || text.startsWith('#!'))
        files.push({ text, shell: SHELL_FILE.test(file) || SHELL_LINE.test(text) });
    } catch {
      // A word that is not a readable file is not a script this command runs.
    }
  }
  return files;
}

/**
 * Why a command's text, or a script it runs, is held, or undefined. `scripts` says whether to read
 * the scripts it runs, one level deep; `shell` whether its text is shell, with here-documents.
 */
function commandHeld(text, where, depth, { scripts, shell }) {
  if (depth > DEPTH_LIMIT) return undefined;
  if (SIGN_IN_FILE.test(text) || text.includes(path.join(where.home, '.railway')) || GRAPHQL.test(text))
    return SIGN_IN;
  for (const words of railwayLists(text)) {
    const held = heldBy(words);
    if (held) return held;
  }
  const { rest, code } = shell ? hereDocuments(text) : { rest: text, code: [] };
  const { segments, inner } = lex(rest);
  for (const words of segments) {
    const starts = words.flatMap((word, i) => (isRailway(word) ? [i] : []));
    for (const [n, start] of starts.entries()) {
      const held = heldBy(words.slice(start + 1, starts[n + 1] ?? words.length));
      if (held) return held;
    }
    for (const [i, word] of words.entries()) {
      if (base(word) !== 'infinitary-integrations-axi' || words[i + 1] !== 'call') continue;
      const held = /railway/i.test(words[i + 2] ?? '') && connectionHeld(words[i + 3], words[i + 4]);
      if (held) return held;
    }
  }
  for (const part of [...code, ...inner.map((part) => ({ text: part, shell: true }))]) {
    const held = commandHeld(part.text, where, depth + 1, { scripts, shell: part.shell });
    if (held) return held;
  }
  if (!scripts) return undefined;
  for (const script of scriptsRun(segments, where)) {
    const held = commandHeld(script.text, where, depth + 1, { scripts: false, shell: script.shell });
    if (held) return held;
  }
  return undefined;
}

const inside = (file, folder) =>
  file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);

/**
 * Why a tool call is held, or undefined to let it go on. `input` is Claude Code's PreToolUse input;
 * `home` is the folder whose `.railway` folder holds Railway's sign-in.
 */
export function decide(input, home = os.homedir()) {
  const args = input?.tool_input ?? {};
  const cwd = typeof input?.cwd === 'string' ? input.cwd : process.cwd();
  if (typeof args.command === 'string')
    return commandHeld(args.command, { cwd, home }, 0, { scripts: true, shell: true });
  const signIn = path.join(home, '.railway');
  for (const key of ['file_path', 'path', 'notebook_path']) {
    if (typeof args[key] !== 'string') continue;
    const file = path.resolve(cwd, args[key].replace(/^~(?=\/|$)/, home));
    if (inside(file, signIn)) return SIGN_IN;
    // A search from the home folder or above reaches the sign-in file too.
    if (input.tool_name === 'Grep' && inside(home, file)) return SIGN_IN;
  }
  return undefined;
}

function main() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
    const held = decide(JSON.parse(raw));
    if (held) ask(held);
  } catch {
    // An input this hook cannot read is held when it mentions Railway at all.
    if (/railway/i.test(raw)) ask(VARIABLES);
  }
}

function ask(reason) {
  const hookSpecificOutput = {
    hookEventName: 'PreToolUse',
    permissionDecision: 'ask',
    permissionDecisionReason: reason,
  };
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
