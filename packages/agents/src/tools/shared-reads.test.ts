/**
 * The shared reads (ruling 178; ./shared-reads.ts): what the Person record carried into the
 * conversation and the reviewed knowledge base, reachable by every lane and read-only.
 *
 * Lifted from handyservices-app `server/comms-v2/mcp/shared-reads.test.ts`. The cases for the
 * customer's record, the quote reads and the board reads went with those tools, which join this
 * server with the lanes that own what they read.
 */
import { describe, expect, it } from 'vitest';
import { open, recordFact, type CaseFile } from '@handy-os/desk';
import { ToolConnection, TOOL_CATALOGUE, isRefusal } from './connection';
import { emptyKb, type KbReader } from './knowledge';
import { NOTHING_ON_THE_NUMBER, SHARED_READ_TOOLS } from './shared-reads';
import { SHARED_TOOLS, laneSharedContext } from './shared-server';

function fixture(text = 'Leaking tap', channel: 'whatsapp' | 'form' = 'whatsapp'): CaseFile {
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
    channel,
    address: '+447700900942',
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel, kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

/** The context the gateway writes onto a new conversation for a returning person (desk/person-context.ts). */
function carryContext(file: CaseFile, viaChannel: 'whatsapp' | 'form' = 'whatsapp'): void {
  const rec = recordFact(file, {
    key: 'earlier_job',
    value: 'Hang a door (done)',
    source: {
      kind: 'person_context',
      personId: 'p1',
      item: 'thread',
      ref: 'case_earlier',
      viaKey: 'phone:+447700900942',
      viaChannel,
    },
    by: 'person',
  });
  if (!rec.ok) throw new Error(rec.reason);
}

const KB: KbReader = {
  async list() {
    return [
      {
        id: 'kb-areas',
        topic: 'Which areas do you cover?',
        approvedWords: 'We cover Nottingham and the surrounding areas, Beeston and West Bridgford included.',
      },
      {
        id: 'kb-payment',
        topic: 'How do I pay?',
        approvedWords: 'You can pay by card or bank transfer once the job is done.',
      },
    ];
  },
};

async function laneConnection(file: CaseFile, sources: Parameters<typeof laneSharedContext>[1] = {}) {
  return ToolConnection.open('scoping', {
    scoping: { file: (id: string) => (id === file.id ? structuredClone(file) : null) },
    shared: laneSharedContext(() => file, sources),
  });
}

/** A read's answer, or a thrown error naming the refusal: none of these reads is refused unless something is broken. */
async function read<T extends object>(
  conn: ToolConnection,
  tool: string,
  args: Record<string, unknown>,
): Promise<T> {
  const out = await conn.call<T>(tool, args);
  if (isRefusal(out)) throw new Error(`${tool} refused: ${out.reason}`);
  return out;
}

describe('the shared read server carries the `§mcp` "Shared reads" rows (ruling 178)', () => {
  it('lists the two the Scoping lane reads, and every one is read-only', () => {
    expect(SHARED_READ_TOOLS.map((t) => t.name)).toEqual(['person_context', 'kb_lookup']);
    for (const t of SHARED_TOOLS) expect(t.readOnly).toBe(true);
    expect(TOOL_CATALOGUE.shared).toEqual(SHARED_READ_TOOLS.map((t) => t.name));
  });

  it('every lane reaches them, and so does the ask agent (X15)', async () => {
    for (const connector of ['scoping', 'quoting', 'diary', 'service', 'ask'] as const) {
      const file = fixture();
      const conn = await ToolConnection.open(connector, {
        shared: laneSharedContext(() => file, { kb: KB }),
        ...(connector === 'scoping'
          ? { scoping: { file: (id: string) => (id === file.id ? structuredClone(file) : null) } }
          : {}),
        ...(connector === 'quoting'
          ? { quoting: { file: (id: string) => (id === file.id ? structuredClone(file) : null) } }
          : {}),
      });
      const out = await read<{ rows: Array<{ id: string }> }>(conn, 'kb_lookup', {
        question: 'which areas do you cover?',
      });
      expect(out.rows.map((r) => r.id)).toEqual(['kb-areas']);
      await conn.close();
    }
  });

  it('a lookup with no reader on the connection finds nothing rather than guessing', async () => {
    const file = fixture();
    const conn = await laneConnection(file);
    const out = await read<{ rows: unknown[]; note: string }>(conn, 'kb_lookup', {
      question: 'which areas do you cover?',
    });
    expect(out.rows).toEqual([]);
    expect(out.note).toMatch(/no reviewed knowledge base/);
    await conn.close();
  });
});

describe('person_context (answer 148)', () => {
  it('names the earlier job on the number, with the fact to cite', async () => {
    const file = fixture();
    carryContext(file);
    const conn = await laneConnection(file);
    const out = await read<{
      known: boolean;
      items: Array<{ kind: string; ref: string; value: string; speakable: boolean; factId: string }>;
    }>(conn, 'person_context', { caseFileId: file.id });
    expect(out.known).toBe(true);
    expect(out.items).toEqual([
      expect.objectContaining({
        kind: 'thread',
        ref: 'case_earlier',
        value: 'Hang a door (done)',
        speakable: true,
      }),
    ]);
    expect(file.facts.find((f) => f.id === out.items[0]!.factId)?.value).toBe('Hang a door (done)');
    await conn.close();
  });

  it('says plainly when there is nothing on the number: the one case `§escalation` still holds', async () => {
    const file = fixture();
    const conn = await laneConnection(file);
    const out = await read<{ known: boolean; items: unknown[]; note: string }>(conn, 'person_context', {
      caseFileId: file.id,
    });
    expect(out.known).toBe(false);
    expect(out.items).toEqual([]);
    expect(out.note).toBe(NOTHING_ON_THE_NUMBER);
    await conn.close();
  });

  it('a context read on a web-form turn is carried but not speakable yet (answer 176)', async () => {
    const file = fixture('Leaking tap', 'form');
    carryContext(file, 'form');
    const conn = await laneConnection(file);
    const out = await read<{ known: boolean; items: Array<{ speakable: boolean }> }>(conn, 'person_context', {
      caseFileId: file.id,
    });
    expect(out.known).toBe(true);
    expect(out.items[0]!.speakable).toBe(false);
    await conn.close();
  });
});

describe('a carried location reaches no model (answer 220)', () => {
  function carryLocation(file: CaseFile): void {
    const rec = recordFact(file, {
      key: 'earlier_location',
      value: 'NG9 2AB',
      source: {
        kind: 'person_context',
        personId: 'p1',
        item: 'location',
        ref: 'case_earlier',
        viaKey: 'phone:+447700900942',
        viaChannel: 'whatsapp',
      },
      by: 'person',
    });
    if (!rec.ok) throw new Error(rec.reason);
  }

  it('person_context leaves it out, and keeps the rest', async () => {
    const file = fixture();
    carryContext(file);
    carryLocation(file);
    const conn = await laneConnection(file);
    const context = await read<{ items: Array<{ kind: string }> }>(conn, 'person_context', {
      caseFileId: file.id,
    });
    expect(context.items.map((i) => i.kind)).toEqual(['thread']);
    expect(JSON.stringify(context)).not.toContain('NG9 2AB');
    await conn.close();
  });
});

describe('kb_lookup: the reviewed knowledge base, on the shared server (X15)', () => {
  it('returns the matching row verbatim, with its id as the source', async () => {
    const file = fixture();
    const conn = await laneConnection(file, { kb: KB });
    const out = await read<{
      rows: Array<{ id: string; body: string; source: { kind: string; entryId: string } }>;
    }>(conn, 'kb_lookup', { question: 'do you take card payments?' });
    expect(out.rows[0]).toMatchObject({
      id: 'kb-payment',
      body: 'You can pay by card or bank transfer once the job is done.',
      source: { kind: 'knowledge_base', entryId: 'kb-payment' },
    });
    await conn.close();
  });

  it('finding nothing is an answer, not a guess', async () => {
    const file = fixture();
    const conn = await laneConnection(file, { kb: emptyKb });
    const out = await read<{ rows: unknown[] }>(conn, 'kb_lookup', { question: 'do you work weekends?' });
    expect(out.rows).toEqual([]);
    await conn.close();
  });

  it('asked for the shelf, a row sharing no word with the question follows the ones that do; unasked, it is not returned', async () => {
    const file = fixture();
    const conn = await laneConnection(file, { kb: KB });
    const plain = await read<{ rows: Array<{ id: string }> }>(conn, 'kb_lookup', {
      question: 'do i need to be in when youre here? and how do i pay the rest?',
    });
    expect(plain.rows.map((r) => r.id)).toEqual(['kb-payment']);
    const shelf = await read<{ rows: Array<{ id: string; source: { kind: string; entryId: string } }> }>(
      conn,
      'kb_lookup',
      { question: 'do i need to be in when youre here? and how do i pay the rest?', shelf: true },
    );
    expect(shelf.rows.map((r) => r.id)).toEqual(['kb-payment', 'kb-areas']);
    expect(shelf.rows[1]!.source).toEqual({ kind: 'knowledge_base', entryId: 'kb-areas' });
    // An empty shelf is still nothing, and so is a blank question.
    const empty = await laneConnection(file, { kb: emptyKb });
    expect(
      (await read<{ rows: unknown[] }>(empty, 'kb_lookup', { question: 'how do I pay?', shelf: true })).rows,
    ).toEqual([]);
    expect(
      (await read<{ rows: unknown[] }>(conn, 'kb_lookup', { question: '  ', shelf: true })).rows,
    ).toEqual([]);
    await conn.close();
    await empty.close();
  });
});

describe('nothing on these reads writes', () => {
  it('a write name is refused before any tool runs', async () => {
    const file = fixture();
    const conn = await laneConnection(file, { kb: KB });
    for (const name of ['update_customer_record', 'write_quote_line', 'record_kb_answer']) {
      const out = await conn.call(name, { caseFileId: file.id });
      expect(isRefusal(out) && out.reason).toMatch(/no tool on these servers writes/);
    }
    await conn.close();
  });

  it('the case file a read is given is frozen, so a read cannot change it', async () => {
    const file = fixture();
    carryContext(file);
    const before = JSON.stringify(file);
    const conn = await laneConnection(file, { kb: KB, turn: file.turns[0]!, party: file.parties[0]! });
    await conn.call('person_context', { caseFileId: file.id });
    await conn.call('kb_lookup', { question: 'which areas do you cover?' });
    expect(JSON.stringify(file)).toBe(before);
    await conn.close();
  });
});
