/**
 * The bench's Mark bad routes (HAO-1855 playground-save-case, acceptance 2, 4 and 5), called as the browser
 * calls them, against a temporary cases folder. The recorded inspection is the bench's own multi-job journey.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, expect, it } from 'vitest';
import type { JourneyInspection } from '../conversations/inspection';
import { casesRoute, type CasesDeps } from './cases-route';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const inspection = JSON.parse(
  readFileSync(join(__dirname, '../../apps/web/bench/chat/fixtures/multi-job-quote.json'), 'utf8'),
) as JourneyInspection;

/** The runner's own numbers of the turns it played: turn 8 of the file (an if_asked turn) was not asked. */
const PLAYED = [1, 2, 3, 4, 5, 6, 7, 9];
const deps = (more: Partial<CasesDeps> = {}) => {
  const casesDir = mkdtempSync(join(tmpdir(), 'cases-route-'));
  dirs.push(casesDir);
  return {
    casesDir,
    origin: 'http://bench.test',
    sourceOf: async () => ({ inspection, played: PLAYED }),
    hasMedia: () => false,
    ...more,
  };
};
const form = {
  journey: '01-two-jobs-has-parts',
  path: 0,
  turn: 2,
  note: 'It asked two questions at once.',
  ticks: [{ id: 'questions' }],
  confirmedInvented: true,
};
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://bench.test/__bench/cases', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'bench.test',
      origin: 'http://bench.test',
      ...headers,
    },
    body: JSON.stringify(body),
  });

it('saves from the bench page, keeps the journey photo turn as a photo, and lists the case', async () => {
  const d = deps();
  const res = await casesRoute(post(form), d);
  expect(res.status).toBe(200);
  const { id, cases } = (await res.json()) as { id: string; cases: { id: string; state: string }[] };
  expect(id).toMatch(/^\d+-marked-bad$/);
  expect(cases).toEqual([expect.objectContaining({ id, state: 'saved', turns: 2 })]);
  const saved = parseYaml(readFileSync(join(d.casesDir, `${id}.yaml`), 'utf8'));
  expect(saved.turns).toHaveLength(2);
  const photoTurn = await casesRoute(post({ ...form, turn: 4 }), d);
  const photo = parseYaml(
    readFileSync(join(d.casesDir, `${((await photoTurn.json()) as { id: string }).id}.yaml`), 'utf8'),
  );
  expect(photo.turns[3].media.map((m: { kind: string }) => m.kind)).toEqual(['photo', 'photo']);
});

it('replays only the turns the run played: a turn skipped because it was not asked is left out', async () => {
  const d = deps();
  const res = await casesRoute(post({ ...form, turn: 8 }), d);
  const { id } = (await res.json()) as { id: string };
  const turns = parseYaml(readFileSync(join(d.casesDir, `${id}.yaml`), 'utf8')).turns as {
    customer: string[];
  }[];
  expect(turns).toHaveLength(8);
  expect(turns.flatMap((t) => t.customer)).not.toContain("It's battery powered");
  expect(turns.at(-1)!.customer).toEqual(['Is the doorbell on that same price?']);
  // The postcode of an earlier turn is passed through the rewriter, which keeps its district.
  expect(turns.flatMap((t) => t.customer)).toContain('NG7 1AA');
});

it('refuses each broken variant of the write, writing nothing: no origin, another origin, another method, another type', async () => {
  const d = deps();
  const send = (init: { method?: string; headers?: Record<string, string> }) =>
    casesRoute(
      new Request('http://bench.test/__bench/cases', {
        method: init.method ?? 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://bench.test', ...init.headers },
        ...(init.method === 'GET' ? {} : { body: JSON.stringify(form) }),
      }),
      d,
    );
  const noOrigin = new Request('http://bench.test/__bench/cases', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(form),
  });
  expect((await casesRoute(noOrigin, d)).status).toBe(403);
  for (const origin of [
    'https://other.example',
    'http://bench.test:81',
    'http://bench.test.evil.example',
    'null',
  ])
    expect((await send({ headers: { origin } })).status, origin).toBe(403);
  for (const method of ['PUT', 'PATCH', 'DELETE']) expect((await send({ method })).status, method).toBe(405);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonx', ''])
    expect((await send({ headers: { 'content-type': type } })).status, type).toBe(415);
  expect(readdirSync(d.casesDir)).toEqual([]);
  expect((await send({ headers: { 'content-type': 'application/json; charset=utf-8' } })).status).toBe(200);
});

it('refuses a journey that is not a bench journey and a body that is not a Mark bad form, writing nothing', async () => {
  const d = deps();
  expect((await casesRoute(post({ ...form, journey: '../../etc/passwd' }), d)).status).toBe(400);
  for (const bad of [
    { ...form, turn: 'x' },
    { ...form, ticks: 'questions' },
    { ...form, note: 4 },
    { note: 'x' },
  ])
    expect((await casesRoute(post(bad), d)).status).toBe(400);
  expect(readdirSync(d.casesDir)).toEqual([]);
});

it('refuses the curated STOP journey and a turn that only runs when asked, with a plain message', async () => {
  const d = deps({ sourceOf: async () => ({ inspection, played: [1, 2, 3, 4, 5, 6, 7, 8] }) });
  const stop = await casesRoute(post({ ...form, journey: '134-stop-and-unsubscribe' }), d);
  expect({ status: stop.status, reason: ((await stop.json()) as { reason: string }).reason }).toEqual({
    status: 422,
    reason: 'unsupported',
  });
  const asked = await casesRoute(post({ ...form, turn: 8 }), d);
  const body = (await asked.json()) as { reason: string; error: string };
  expect({ status: asked.status, reason: body.reason }).toEqual({ status: 422, reason: 'unsupported' });
  expect(body.error).toMatch(/only runs when the desk asked/);
  expect(readdirSync(d.casesDir)).toEqual([]);
});

it('refuses without the invented-words confirmation, with no note, and for a turn with no customer message', async () => {
  const d = deps();
  for (const [more, reason] of [
    [{ confirmedInvented: false }, 'not_confirmed'],
    [{ note: ' ' }, 'note_required'],
    [{ turn: 99 }, 'no_turn'],
  ] as const) {
    const res = await casesRoute(post({ ...form, ...more }), d);
    expect({ status: res.status, reason: ((await res.json()) as { reason: string }).reason }).toEqual({
      status: 422,
      reason,
    });
  }
  expect(readdirSync(d.casesDir)).toEqual([]);
});

it('refuses a live chat that holds a photo or voice note, which a case cannot replay', async () => {
  const d = deps({ hasMedia: () => true });
  const res = await casesRoute(
    post({ ...form, journey: undefined, path: undefined, phone: '+447700900123' }),
    d,
  );
  expect(((await res.json()) as { reason: string }).reason).toBe('media');
});

it('offers only lead tools and the listed cases, and one damaged file does not hide the rest', async () => {
  const d = deps();
  await casesRoute(post(form), d);
  writeFileSync(join(d.casesDir, '999-marked-bad.yaml'), 'turns: [');
  const res = await casesRoute(new Request('http://bench.test/__bench/cases'), d);
  const body = (await res.json()) as { tools: string[]; cases: { state: string }[] };
  expect(body.tools).not.toContain('analyse_media');
  expect(body.tools).toContain('send_message');
  expect(body.cases.map((c) => c.state)).toEqual(['saved', 'unreadable']);
  mkdirSync(join(d.casesDir, 'x'));
});

it('files the fix once per save with the id and file path, and lists the state git gives', async () => {
  const calls: string[][] = [];
  const d = deps({
    onSave: async (id: string, file: string) => void calls.push([id, file]),
    stateOf: () => 'fix_open' as const,
  });
  const res = await casesRoute(post(form), d);
  const { id, cases } = (await res.json()) as { id: string; cases: { state: string }[] };
  expect(calls).toEqual([[id, join(d.casesDir, `${id}.yaml`)]]);
  expect(cases).toEqual([expect.objectContaining({ state: 'fix_open' })]);

  await casesRoute(post({ ...form, note: '' }), d);
  expect(calls).toHaveLength(1);
});
