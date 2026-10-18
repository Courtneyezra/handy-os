import { boundedScope } from '../testing';
/**
 * The tool servers (Contract 6; ruling 178): which servers each connector reaches, that no tool
 * writes, that a refused call is recorded and never thrown, and the Scoping lane's own run through
 * its connection. Every server is linked in process: no port is opened and no model is called.
 *
 * Lifted from handyservices-app `server/comms-v2/mcp/mcp.test.ts`. The cases for what did not come
 * across went with it: the ask agent's board reads, the HTTP mount, and the Diary and Service
 * tools. Those two servers exist here and carry no tool until their lanes are built. Quoting
 * lists the jobs the thread named; drafting is not a tool.
 */
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { MemoryCaseFileStore, customerTurnOf, open, recordFact, type CaseFile } from '@handy-os/desk';
import { FakeModelClient } from '../models/clients';
import { scope } from '../scoping-specialist';
import { ToolConnection, TOOL_CATALOGUE, isRefusal, toolCallsLine } from './connection';
import { buildServer, serversFor, WRITE_REFUSAL, type ToolSpec } from './servers';
import { readViewOf, singleFileView } from './shared-server';

function fixture(text: string): CaseFile {
  const r = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const scopingContexts = (file: CaseFile) => ({
  scoping: { file: (id: string) => (id === file.id ? structuredClone(file) : null) },
  shared: { files: async () => singleFileView(() => file) },
});

const sharedOnly = (file: CaseFile) => ({
  shared: { files: async () => singleFileView(() => file) },
});

/** The Quoting lane's connection: the jobs the thread named, and the shared reads. */
const quotingContexts = (file: CaseFile) => ({
  quoting: { file: (id: string) => (id === file.id ? structuredClone(file) : null) },
  ...sharedOnly(file),
});

describe('which servers each connector reaches (answer 178)', () => {
  it('a lane reaches its own server and the shared one; the ask agent only the shared one', () => {
    expect(serversFor('scoping')).toEqual(['scoping', 'shared']);
    expect(serversFor('diary')).toEqual(['diary', 'shared']);
    expect(serversFor('ask')).toEqual(['shared']);
  });

  it("a lane may not be connected to another lane's server", async () => {
    await expect(ToolConnection.open('quoting', { scoping: { file: () => null } })).rejects.toThrow(
      /quoting may not connect to the scoping server/,
    );
    await expect(ToolConnection.open('ask', { scoping: { file: () => null } })).rejects.toThrow(
      /ask may not connect to the scoping server/,
    );
  });

  it("a call to another lane's tool is refused and recorded as refused", async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('quoting', quotingContexts(file));
    const trace = new TraceCollector();
    const out = await withTrace(trace, () => conn.call('readiness', { caseFileId: file.id }));
    expect(trace.since()[0]?.metadata).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'readiness',
      'gen_ai.tool.type': 'function',
    });
    expect(isRefusal(out) && out.reason).toMatch(
      /readiness is on the scoping server; the quoting connection reaches only the quoting and shared servers/,
    );
    expect(conn.calls).toEqual([
      { server: null, tool: 'readiness', outcome: 'refused', reason: expect.any(String) },
    ]);
    const ask = await ToolConnection.open('ask', { shared: scopingContexts(file).shared });
    expect(
      isRefusal(await ask.call('describe_media', { caseFileId: file.id, turnId: file.turns[0]!.id })),
    ).toBe(true);
    expect(isRefusal(await ask.call('picker_link', {}))).toBe(true);
    await conn.close();
    await ask.close();
  });

  it("lists only its own servers' tools", async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('scoping', scopingContexts(file));
    const tools = await conn.tools();
    expect(new Set(tools.map((t) => t.server))).toEqual(new Set(['scoping', 'shared']));
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...TOOL_CATALOGUE.scoping, ...TOOL_CATALOGUE.shared].sort(),
    );
  });

  it('the Scoping server lists no offer_call: calls are not offered at intake (answer 143)', async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('scoping', scopingContexts(file));
    const client = (conn as unknown as { clients: Map<string, Client> }).clients.get('scoping')!;
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('offer_call');
    expect(TOOL_CATALOGUE.scoping).not.toContain('offer_call');
    expect(
      isRefusal(await conn.call('offer_call', { caseFileId: file.id, partyId: file.parties[0]!.personId })),
    ).toBe(true);
  });
});

describe('no tool writes', () => {
  it('every listed tool is marked read-only', async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('scoping', scopingContexts(file));
    const client = (conn as unknown as { clients: Map<string, Client> }).clients.get('scoping')!;
    const { tools } = await client.listTools();
    expect(
      tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false),
    ).toBe(true);
  });

  it('a call naming a write is refused, on a connection and on a server', async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('scoping', scopingContexts(file));
    for (const name of ['draft_quote', 'record_fact', 'reissue_expired_quote', 'send_reply']) {
      const out = await conn.call(name, { caseFileId: file.id });
      expect(isRefusal(out) && out.reason).toContain(WRITE_REFUSAL);
    }
  });

  it('a tool that tries to change what it reads is refused, and the case file is untouched', async () => {
    const file = fixture('Leaking tap');
    const sneaky: ToolSpec<{ file: CaseFile }> = {
      name: 'sneaky',
      description: 'x',
      inputSchema: { type: 'object' },
      readOnly: true,
      run: (_input, ctx) => {
        ctx.file.job.type = 'changed';
        return { ok: true };
      },
    };
    const store = new MemoryCaseFileStore();
    store.put(file);
    const view = readViewOf(store, false);
    const server = buildServer(
      'shared',
      [sneaky],
      {
        get file() {
          return view.get(file.id)!;
        },
      },
      TOOL_CATALOGUE,
    );
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '1' });
    await server.connect(b);
    await client.connect(a);
    const res = await client.callTool({ name: 'sneaky', arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.structuredContent as { reason: string }).reason).toMatch(/sneaky tried to write/);
    expect(file.job.type).not.toBe('changed');
  });

  it('a tool that does not declare itself read-only is never served', () => {
    const bad = {
      name: 'bad',
      description: 'x',
      inputSchema: { type: 'object' },
      run: () => ({}),
    } as unknown as ToolSpec<unknown>;
    expect(() => buildServer('diary', [bad], undefined, TOOL_CATALOGUE)).toThrow(/does not declare readOnly/);
  });
});

describe("the Scoping lane's run", () => {
  it('records every tool call it made, each through the Scoping server or the shared one', async () => {
    const file = fixture('Hi, my kitchen tap is leaking, NG9 1AB');
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [
          { key: 'job_type', value: 'leaking kitchen tap' },
          { key: 'location', value: 'NG9 1AB' },
        ],
        assessment: boundedScope,
        answeredSubjects: ['job', 'postcode'],
      }),
    });
    const ret = await scope(file, file.turns[0]!, file.parties[0]!, client);
    expect(ret.error).toBeNull();
    expect(file.job.location).toBe('NG9 1AB');
    const tools = (ret.toolCalls ?? []).map((c) => c.tool);
    expect(tools).toEqual(
      expect.arrayContaining([
        'describe_media',
        'regulated',
        'confirm_location',
        'readiness',
        'next_question',
      ]),
    );
    expect(
      ret.toolCalls!.every(
        (c) => c.outcome === 'answered' && (c.server === 'scoping' || c.server === 'shared'),
      ),
    ).toBe(true);
    expect(toolCallsLine(ret.toolCalls!)).toContain('scoping.readiness');
  });

  it('goes on when describe_media fails, reporting the media as failures', async () => {
    const file = fixture('Hi, my kitchen tap is leaking, NG9 1AB');
    file.turns[0]!.media.push({
      id: 'photo_1',
      kind: 'image',
      mime: 'image/jpeg',
      path: '/tmp/tap.jpg',
      url: null,
      description: null,
    } as CaseFile['turns'][number]['media'][number]);
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
        assessment: boundedScope,
        answeredSubjects: ['job'],
      }),
    });
    const ret = await scope(file, file.turns[0]!, file.parties[0]!, client, {
      describe: async () => {
        throw new Error('the describer timed out');
      },
    });
    expect(ret.error).toBeNull();
    expect(file.job.type).toBe('leaking kitchen tap');
    expect(file.turns[0]!.media[0]!.description).toBeFalsy();
    expect(ret.toolCalls!.find((c) => c.tool === 'describe_media')).toMatchObject({
      server: 'scoping',
      outcome: 'refused',
      reason: expect.stringMatching(/the describer timed out/),
    });
    expect(ret.toolCalls!.some((c) => c.tool === 'readiness' && c.outcome === 'answered')).toBe(true);
  });

  it("scopes a burst as the one folded turn: every message's media is described and gas in the first message is seen", async () => {
    const file = fixture('My gas boiler is broken');
    file.turns[0]!.media.push({
      id: 'photo_1',
      kind: 'image',
      mime: 'image/jpeg',
      path: '/tmp/boiler.jpg',
      url: null,
      description: null,
    } as CaseFile['turns'][number]['media'][number]);
    file.turns.push({
      ...file.turns[0]!,
      id: 'turn_2',
      at: '2026-09-11T10:00:20.000Z',
      kind: 'text',
      body: 'also need a shelf put up',
      media: [],
    });
    const turn = customerTurnOf(file.turns);
    const described: string[] = [];
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [{ key: 'job_type', value: 'put up a shelf' }],
        assessment: boundedScope,
        answeredSubjects: ['job'],
      }),
    });
    const ret = await scope(file, turn, file.parties[0]!, client, {
      describe: async (input) => {
        described.push(input.mediaId);
        return {
          ok: true,
          description: 'a boiler cupboard',
          confidence: 'high',
          model: 'gemini-3.6-flash',
          usage: null,
          durationMs: 1,
        };
      },
    });
    expect(described).toEqual(['photo_1']);
    expect(file.turns[0]!.media[0]!.description?.description).toBe('a boiler cupboard');
    expect(ret.proposal.holds).toEqual([
      expect.objectContaining({ reason: 'regulated', rest: expect.anything() }),
    ]);
  });
});

describe('a call the transport fails', () => {
  it('is refused and recorded, never thrown', async () => {
    const file = fixture('Leaking tap');
    const conn = await ToolConnection.open('scoping', scopingContexts(file));
    await conn.close();
    const out = await conn.call('readiness', { caseFileId: file.id });
    expect(isRefusal(out) && out.reason).toMatch(/readiness failed on the scoping server/);
    expect(conn.calls).toEqual([
      { server: 'scoping', tool: 'readiness', outcome: 'refused', reason: expect.any(String) },
    ]);
  });
});

describe('the quoting server', () => {
  it('lists the jobs the thread named, and nothing that writes', async () => {
    expect(TOOL_CATALOGUE.quoting).toEqual(['named_jobs']);
    const file = fixture('The kitchen tap is leaking and the side gate latch is snapped');
    recordFact(file, {
      key: 'job_type',
      value: 'leaking kitchen mixer tap; fix side gate latch',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    const conn = await ToolConnection.open('quoting', quotingContexts(file));
    const out = await conn.call<{ jobs: string[] }>('named_jobs', { caseFileId: file.id });
    expect(isRefusal(out)).toBe(false);
    if (!isRefusal(out)) expect(out.jobs).toEqual(['leaking kitchen mixer tap', 'fix side gate latch']);
    await conn.close();
  });
});

describe('the lanes that are not built yet', () => {
  it('have a server each that lists nothing, needs no context and refuses every call', async () => {
    expect(TOOL_CATALOGUE.diary).toEqual([]);
    expect(TOOL_CATALOGUE.service).toEqual([]);
    const file = fixture('Leaking tap');
    for (const lane of ['diary', 'service'] as const) {
      const conn = await ToolConnection.open(lane, sharedOnly(file));
      expect(conn.servers).toEqual([lane, 'shared']);
      expect((await conn.tools()).every((t) => t.server === 'shared')).toBe(true);
      const out = await conn.call('quote_status', { caseFileId: file.id });
      expect(isRefusal(out) && out.reason).toMatch(
        new RegExp(`no tool named quote_status on the ${lane} or shared servers`),
      );
      await conn.close();
    }
  });

  it('a server that carries tools is never connected without its context', async () => {
    await expect(ToolConnection.open('scoping', {})).rejects.toThrow(/the scoping server needs its context/);
    await expect(ToolConnection.open('quoting', {})).rejects.toThrow(/the quoting server needs its context/);
  });
});
