/**
 * The Quoting specialist: every job the thread named becomes a line, the draft waits for the
 * assigned handyman, and a quiet turn never carries the job-list question. Scripted models and a
 * fake drafter. No price is written here.
 */
import { describe, expect, it } from 'vitest';
import {
  JOB_LIST_QUESTION,
  JOB_LIST_SUBJECT,
  appendTurn,
  holdItem,
  releaseItem,
  ask,
  open,
  recordFact,
  scopeFactIds,
  type CaseFile,
  type Turn,
} from '@handy-os/desk';
import { jobFieldKey } from '@handy-os/domain';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { Desk } from './desk';
import { FakeModelClient } from './models/clients';
import {
  JOB_LIST_QUIET_MS,
  quote,
  type DraftInput,
  type QuotingLane,
  type QuoteRoute,
} from './quoting-specialist';
import {
  boundedScope,
  RecordingGate,
  StubDoor,
  composerWrites,
  routerReading,
  scopingReading,
} from './testing';

const tapLine = {
  title: 'Replace kitchen mixer tap',
  category: 'plumbing_minor' as const,
  qty: 1,
  detail: 'leaking at the base',
  assumptions: [] as string[],
  notIncluded: [] as string[],
};
const gateLine = {
  title: 'Repair side gate latch',
  category: 'carpentry' as const,
  qty: 1,
  detail: 'snapped',
  assumptions: [] as string[],
  notIncluded: [] as string[],
};
const tapOnly = { lines: [tapLine], missing: [] as string[] };
const tapAndGate = { ...tapOnly, lines: [tapLine, gateLine] };

function fixture(text: string, jobType: string): CaseFile {
  const opened = open({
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
    firstTurn: { at: '2026-10-03T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const file = opened.value;
  const recorded = recordFact(file, {
    key: 'job_type',
    value: jobType,
    source: { kind: 'thread', turnId: file.turns[0]!.id },
    by: 'scoping',
  });
  if (!recorded.ok) throw new Error(recorded.reason);
  const postcode = /[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}/.exec(text)?.[0];
  if (postcode) {
    const located = recordFact(file, {
      key: 'location',
      value: postcode,
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    if (!located.ok) throw new Error(located.reason);
  }
  recordFact(file, {
    key: 'scoping_assessment',
    value: JSON.stringify({
      assessment: boundedScope,
      scopeFactIds: scopeFactIds(file),
      evaluatedTurnId: file.turns[0]!.id,
    }),
    source: { kind: 'thread', turnId: file.turns[0]!.id },
    by: 'scoping',
  });
  return file;
}

function later(file: CaseFile, body: string): Turn {
  const at = new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString();
  const added = appendTurn(file, {
    at,
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: file.parties[0]!.personId,
    kind: 'text',
    body,
    media: [],
    runId: null,
    approver: null,
  });
  if (!added.ok) throw new Error(added.reason);
  return added.value;
}

function lane(): { lane: QuotingLane; drafts: DraftInput[] } {
  const drafts: DraftInput[] = [];
  return {
    drafts,
    lane: {
      jobIdOf: () => 'job-1',
      draft: {
        draft: async (input) => {
          drafts.push(input);
          return {
            quoteId: 'quote-1',
            versionId: 'version-1',
            created: true,
            estimatorFailed: null,
            lines: [],
          };
        },
      },
    },
  };
}

const routeOf = (over: Partial<QuoteRoute> = {}): QuoteRoute => ({
  intent: 'quote_request',
  turnKind: 'answer',
  asks: [{ intent: 'quote_request' }],
  ...over,
});

const intakes = (client: FakeModelClient) => client.calls.filter((c) => /lines of a quote/.test(c.system));

describe('every job the thread named is a line of the quote', () => {
  const twoJobFile = () =>
    fixture(
      'kitchen tap leaking and the side gate latch snapped, NG9 2AB',
      'replace leaking kitchen mixer tap; fix side gate latch',
    );
  const draft = (file: CaseFile, client: FakeModelClient, quoting: QuotingLane) =>
    quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, { lane: quoting, jobId: 'job-1' });

  it.each(['Install roller blinds', 'Window dressing'])(
    'keeps the assumed wall off other jobs during intake: %s',
    async (title) => {
      const file = fixture('fit blinds and mount TV, NG9 2AB', 'fit blinds; mount TV');
      const turn = file.turns[0]!;
      for (const [key, value] of [
        ['category', 'odd_jobs'],
        ['job_type', 'fit blinds; mount TV'],
        [jobFieldKey('wall_type', 'mount TV'), 'plasterboard'],
      ] as const)
        expect(
          recordFact(file, {
            key,
            value,
            by: 'agent:lead',
            confidence: 0.95,
            source: { kind: 'thread', turnId: turn.id },
          }).ok,
        ).toBe(true);
      const client = new FakeModelClient({
        specialist: () => ({
          lines: [
            { ...gateLine, title, category: 'curtain_blinds' },
            { ...gateLine, title: 'Mount TV on plasterboard', category: 'tv_mounting' },
          ],
          missing: [],
        }),
      });
      const { lane: quoting, drafts } = lane();
      await quote(file, turn, file.parties[0]!, routeOf(), client, {
        lane: quoting,
        jobId: 'job-1',
        gatePassed: true,
      });
      expect(drafts).toHaveLength(1);
      expect(
        drafts[0]!.lines.find((line) => line.title === 'Mount TV on plasterboard')!.assumptions,
      ).not.toContain('Assumes solid brick or block wall');
      const blind = drafts[0]!.lines.find((line) => line.title === title)!;
      expect(blind.assumptions?.includes('Assumes solid brick or block wall')).toBe(
        title === 'Install roller blinds',
      );
    },
  );

  it.each(['matched', 'unmatched', 'duplicate'])(
    'keeps description assumptions on their job with safe fallback: %s',
    async (matching) => {
      const file = fixture(
        'replace fence panel and replace kitchen mixer tap, NG9 2AB',
        'replace fence panel; replace kitchen mixer tap',
      );
      for (const [key, value] of [
        ['category', 'odd_jobs'],
        ['job_type', 'replace fence panel; replace kitchen mixer tap'],
      ] as const) {
        recordFact(file, {
          key,
          value,
          by: 'agent:lead',
          confidence: 0.95,
          source: { kind: 'thread', turnId: file.turns[0]!.id },
        });
      }
      appendTurn(file, {
        at: '2026-10-03T10:01:00.000Z',
        channel: 'whatsapp',
        direction: 'outbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: 'Please send a photo of the fence posts.',
        media: [],
        runId: 'run_1',
        approver: 'agent:lead',
      });
      const turn = later(file, 'No photos sorry, please quote from the description');
      const fence = {
        ...gateLine,
        title: matching === 'unmatched' ? 'Replace garden panel' : 'Replace fence panel',
        category: 'fencing' as const,
      };
      const lines = [fence, tapLine, ...(matching === 'duplicate' ? [fence] : [])];
      const client = new FakeModelClient({ specialist: () => ({ lines, missing: [] }) });
      const { lane: quoting, drafts } = lane();
      await quote(file, turn, file.parties[0]!, routeOf(), client, {
        lane: quoting,
        jobId: 'job-1',
        gatePassed: true,
      });
      expect(drafts).toHaveLength(1);
      const posts = 'whether the posts are sound';
      expect(drafts[0]!.lines[0]!.assumptions?.some((text) => text.includes(posts))).toBe(true);
      expect(drafts[0]!.lines[1]!.assumptions?.some((text) => text.includes(posts))).toBe(
        matching !== 'matched',
      );
    },
  );

  it.each([
    'separate',
    'rephrased',
    'single_rephrased',
    'duplicate',
    'ambiguous',
    'missing',
    'duplicate_assessment',
  ])('associates required assumptions safely: %s', async (scenario) => {
    const file = fixture(
      scenario === 'single_rephrased'
        ? 'replace kitchen mixer tap, NG9 2AB'
        : 'replace kitchen mixer tap and bathroom mixer tap, NG9 2AB',
      scenario === 'single_rephrased'
        ? 'replace kitchen mixer tap'
        : 'replace kitchen mixer tap; replace bathroom mixer tap',
    );
    recordFact(file, {
      key: 'scoping_assessment',
      value: JSON.stringify({
        assessment: {
          ...boundedScope,
          lines: [
            {
              ...boundedScope.lines[0],
              task:
                scenario === 'single_rephrased'
                  ? 'Replace chrome kitchen mixer tap'
                  : scenario === 'rephrased'
                    ? 'Replace one kitchen mixer tap'
                    : 'replace kitchen mixer tap',
              assumptions: ['replacement supplied'],
            },
            {
              ...boundedScope.lines[0],
              task: 'replace bathroom mixer tap',
              assumptions: ['source replacement'],
            },
          ],
        },
        scopeFactIds: scopeFactIds(file),
        evaluatedTurnId: file.turns[0]!.id,
      }),
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    ask(file, JOB_LIST_SUBJECT, { now: () => new Date('2026-10-03T10:00:00.000Z') });
    const lines = [tapLine, { ...tapLine, title: 'Replace bathroom mixer tap' }];
    if (scenario === 'single_rephrased') {
      lines.splice(1);
      const fact = file.facts.findLast((f) => f.key === 'scoping_assessment')!;
      const recorded = JSON.parse(fact.value);
      recorded.assessment.lines.splice(1);
      recordFact(file, {
        key: fact.key,
        value: JSON.stringify(recorded),
        source: fact.source,
        by: 'scoping',
      });
    }
    if (scenario === 'duplicate') lines.push({ ...tapLine });
    if (scenario === 'ambiguous') lines[0] = { ...tapLine, title: 'Replace mixer tap' };
    if (scenario === 'missing') lines.splice(0, 1);
    if (scenario === 'duplicate_assessment') {
      const fact = file.facts.findLast((f) => f.key === 'scoping_assessment')!;
      const recorded = JSON.parse(fact.value);
      recorded.assessment.lines.push({ ...recorded.assessment.lines[0], assumptions: [] });
      recordFact(file, {
        key: fact.key,
        value: JSON.stringify(recorded),
        source: fact.source,
        by: 'scoping',
      });
    }
    const client = new FakeModelClient({ specialist: () => ({ lines, missing: [] }) });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    if (!['separate', 'rephrased', 'single_rephrased'].includes(scenario)) {
      expect(drafts).toEqual([]);
      expect(file.job.quoteRef).toBeNull();
      expect(result.proposal.holds).toEqual([
        {
          reason: 'draft_failed',
          match: expect.stringContaining('Scoping assumptions cannot be associated unambiguously'),
        },
      ]);
      return;
    }
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.lines[0]!.assumptions).toEqual(['replacement supplied']);
    if (scenario !== 'single_rephrased')
      expect(drafts[0]!.lines[1]!.assumptions).toEqual(['source replacement']);
  });

  it('asks the model once more by name, and the draft carries the line it then adds', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        /none of your lines covers: "fix side gate latch"/.test(user) ? tapAndGate : tapOnly,
    });
    const file = twoJobFile();
    await draft(file, client, quoting);
    expect(file.job.quoteRef).toBe('quote-1');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual([
      'Replace kitchen mixer tap',
      'Repair side gate latch',
    ]);
    expect(drafts[0]!.added).toBeUndefined();
    expect(intakes(client)).toHaveLength(2);
    expect(intakes(client).at(-1)!.user).toMatch(
      /Work the customer named on this thread that none of your lines covers: "fix side gate latch"/,
    );
  });

  it("a job still left out becomes a line in the customer's words, flagged for the handyman", async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = twoJobFile();
    await draft(file, client, quoting);
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual([
      'Replace kitchen mixer tap',
      'Fix side gate latch',
    ]);
    expect(drafts[0]!.added).toEqual(['Fix side gate latch']);
    expect(drafts[0]!.lines[1]).toMatchObject({ addedFromThread: true });
    expect(intakes(client)).toHaveLength(2);
  });

  it('a job the model says was withdrawn is not forced into a line', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        /none of your lines covers/.test(user)
          ? { ...tapOnly, missing: ['gate latch withdrawn by the customer'] }
          : tapOnly,
    });
    const file = twoJobFile();
    await draft(file, client, quoting);
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual(['Replace kitchen mixer tap']);
    expect(drafts[0]!.added).toBeUndefined();
  });

  // The founder, 4 Dec 2026: Ben's price stays on the jobs a customer's change leaves alone.
  it('keeps a job Ben added that the thread never mentions, and drops the one she took off', async () => {
    // The thread's own job list names the floorboard too, in other words: still one line.
    const file = fixture(
      'kitchen tap leaking, the side gate latch snapped and a floorboard is loose, NG9 2AB',
      'replace leaking kitchen mixer tap; fix side gate latch; loose floorboard',
    );
    const turn = later(file, 'Leave the gate latch please');
    const { lane: quoting, drafts } = lane();
    // The reading lists what the thread says: the floorboard is only on her quote.
    const client = new FakeModelClient({
      specialist: () => ({ ...tapOnly, missing: ['withdrawn: Repair side gate latch'] }),
    });
    await quote(file, turn, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
      gatePassed: true,
      reprice: {
        sourceVersionId: 'version-0',
        standing: ['Replace kitchen mixer tap', 'Repair side gate latch', 'Fix a loose floorboard'],
      },
    });
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual([
      'Replace kitchen mixer tap',
      'Fix a loose floorboard',
    ]);
    expect(intakes(client)[0]!.user).toContain('Fix a loose floorboard');
    expect(intakes(client)[1]!.user).toContain('none of your lines covers: "Fix a loose floorboard"');
    expect(drafts[0]!.reprice).toEqual({
      sourceVersionId: 'version-0',
      withdrawn: ['Repair side gate latch'],
    });
  });

  // HAO-536: a job she added of the same kind as a quoted one is owed a line of its own on a re-price.
  describe('work she added after the quote', () => {
    const outsideTap = 'fit an outside tap in the garden';
    const reprice = (extra: { standing: string[] }) => ({
      sourceVersionId: 'version-0',
      added: [outsideTap],
      ...extra,
    });
    const file = () =>
      fixture('kitchen tap leaking, NG9 2AB', `replace leaking kitchen mixer tap; ${outsideTap}`);
    const run = async (client: FakeModelClient) => {
      const f = file();
      const turn = later(f, 'Could you also fit an outside tap in the garden?');
      const { lane: quoting, drafts } = lane();
      await quote(f, turn, f.parties[0]!, routeOf(), client, {
        lane: quoting,
        jobId: 'job-1',
        gatePassed: true,
        reprice: reprice({ standing: ['Replace kitchen mixer tap'] }),
      });
      return drafts;
    };

    it('asks again when the only line is the kept tap line that shares a word with it', async () => {
      const client = new FakeModelClient({ specialist: () => tapOnly });
      await run(client);
      expect(intakes(client)).toHaveLength(2);
      expect(intakes(client)[1]!.user).toContain(`none of your lines covers: "${outsideTap}"`);
    });

    it('is not covered by a note that a tap she took off was withdrawn', async () => {
      const client = new FakeModelClient({
        specialist: () => ({ lines: [gateLine], missing: ['withdrawn: kitchen mixer tap'] }),
      });
      await run(client);
      expect(intakes(client)).toHaveLength(2);
      expect(intakes(client)[1]!.user).toContain(`none of your lines covers: "${outsideTap}"`);
    });
  });

  it.each(['fallback', 'first_line', 'retry_line', 'retained_line'])(
    'flags a possibly excluded socket for the handyman: %s',
    async (scenario) => {
      const picture = { ...gateLine, title: 'Hang a picture', detail: null };
      const socket = { ...gateLine, title: 'Install a new socket', detail: null };
      const wardrobe = { ...gateLine, title: 'Assemble wardrobe', detail: null };
      const excluded = 'excluded: install a new socket';
      const file = fixture(
        `Please quote to hang a picture and install a new socket${['first_line', 'retained_line'].includes(scenario) ? ' and assemble wardrobe' : ''}, NG9 2AB`,
        `hang a picture; install a new socket${['first_line', 'retained_line'].includes(scenario) ? '; assemble wardrobe' : ''}`,
      );
      let reads = 0;
      const client = new FakeModelClient({
        specialist: () => {
          reads++;
          if (scenario === 'fallback') return { lines: [picture], missing: [excluded] };
          if (scenario === 'first_line')
            return reads === 1
              ? { lines: [picture, socket], missing: [excluded] }
              : { lines: [picture, socket, wardrobe], missing: [] };
          if (scenario === 'retry_line')
            return reads === 1
              ? { lines: [picture], missing: [] }
              : { lines: [picture, socket], missing: [excluded] };
          return reads === 1
            ? { lines: [picture, socket], missing: [] }
            : { lines: [picture, wardrobe], missing: [excluded] };
        },
      });
      const { lane: quoting, drafts } = lane();
      const result = await draft(file, client, quoting);
      expect(result.error).toBeNull();
      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.lines.map((line) => line.title)).toEqual(
        expect.arrayContaining([
          'Hang a picture',
          'Install a new socket',
          ...(['first_line', 'retained_line'].includes(scenario) ? ['Assemble wardrobe'] : []),
        ]),
      );
      const socketLine = drafts[0]!.lines.find((line) => line.title === 'Install a new socket')!;
      expect(socketLine.addedFromThread).toBe(true);
      expect(socketLine.reviewNote).toContain('possibly excluded work');
      expect(socketLine.assumptions).toEqual([]);
      expect(reads).toBe(2);
    },
  );

  it.each([
    ['gas or asbestos: remove gas boiler', 'Remove gas boiler'],
    ['gas or asbestos: remove asbestos', 'Remove asbestos'],
  ])('keeps the exclusion label working: %s', async (missing, title) => {
    const picture = { ...gateLine, title: 'Hang a picture', detail: null };
    const file = fixture(`Please quote to hang a picture and ${title}, NG9 2AB`, `hang a picture; ${title}`);
    const client = new FakeModelClient({
      specialist: () => ({ lines: [picture, { ...picture, title }], missing: [missing] }),
    });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    expect(result.error).toBeNull();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.lines.map((line) => line.title)).toEqual(['Hang a picture']);
    expect(drafts[0]!.added).toBeUndefined();
  });

  it.each([true, false])(
    'keeps eligible work beside an excluded item (model includes it: %s)',
    async (included) => {
      const cupboard = { ...gateLine, title: 'Paint boiler cupboard', detail: 'joinery' };
      const socket = { ...gateLine, title: 'Hang picture', detail: 'above the new socket' };
      const file = fixture(
        'Please quote to paint the boiler cupboard and hang a picture and remove the gas boiler, NG9 2AB',
        'paint boiler cupboard; hang picture; remove gas boiler',
      );
      const client = new FakeModelClient({
        specialist: () => ({
          lines: included ? [cupboard, socket] : [socket],
          missing: ['gas or asbestos: remove gas boiler'],
        }),
      });
      const { lane: quoting, drafts } = lane();
      const result = await draft(file, client, quoting);
      expect(result.error).toBeNull();
      expect(drafts[0]!.lines.map((line) => line.title)).toEqual(
        included ? ['Paint boiler cupboard', 'Hang picture'] : ['Hang picture', 'Paint boiler cupboard'],
      );
    },
  );

  it.each([
    ['install outdoor socket', 'excluded: install a new socket'],
    ['remove internal structural wall', 'excluded: structural wall removal'],
  ])('flags model-excluded qualified work for a person: %s', async (work, exclusion) => {
    const picture = { ...gateLine, title: 'Hang picture', detail: null };
    const file = fixture(`Please quote to hang picture and ${work}, NG9 2AB`, `hang picture; ${work}`);
    const client = new FakeModelClient({
      specialist: () => ({ lines: [picture], missing: [exclusion] }),
    });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    expect(result.error).toBeNull();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.lines.map((line) => line.title)).toEqual([
      'Hang picture',
      work[0]!.toUpperCase() + work.slice(1),
    ]);
    expect(drafts[0]!.lines[1]!.addedFromThread).toBe(true);
    expect(drafts[0]!.lines[1]!.reviewNote).toContain('possibly excluded work');
    expect(drafts[0]!.lines[1]!.assumptions).toEqual([]);
  });

  it.each(['fallback', 'retry_adds', 'retain_first', 'retry_excludes', 'ordinary'])(
    'keeps wall removal distinct from painting: %s',
    async (scenario) => {
      const paint = { ...gateLine, title: 'Paint internal wall', detail: null };
      const removal = { ...gateLine, title: 'Remove structural wall', detail: null };
      const wardrobe = { ...gateLine, title: 'Assemble wardrobe', detail: null };
      const extra = ['retain_first', 'retry_excludes'].includes(scenario) ? '; assemble wardrobe' : '';
      const file = fixture(
        `Please quote to paint internal wall and remove structural wall${extra}, NG9 2AB`,
        `paint internal wall; remove structural wall${extra}`,
      );
      let calls = 0;
      const client = new FakeModelClient({
        specialist: () => {
          calls++;
          const missing =
            scenario === 'ordinary' || (scenario === 'retry_excludes' && calls === 1)
              ? []
              : ['excluded: remove structural wall'];
          const lines =
            scenario === 'retain_first'
              ? calls === 1
                ? [paint, removal]
                : [paint, wardrobe]
              : scenario === 'retry_excludes' && calls > 1
                ? [paint, wardrobe]
                : scenario === 'retry_adds' && calls > 1
                  ? [paint, removal]
                  : [paint];
          return { lines, missing };
        },
      });
      const { lane: quoting, drafts } = lane();
      const result = await draft(file, client, quoting);
      expect(result.error).toBeNull();
      expect(drafts).toHaveLength(1);
      if (scenario === 'ordinary') {
        expect(drafts[0]!.lines.map((line) => line.title)).toEqual(['Paint internal wall']);
        expect(calls).toBe(1);
      } else {
        expect(drafts[0]!.lines.map((line) => line.title)).toEqual(
          ['retain_first', 'retry_excludes'].includes(scenario)
            ? ['Paint internal wall', 'Assemble wardrobe', 'Remove structural wall']
            : ['Paint internal wall', 'Remove structural wall'],
        );
        expect(drafts[0]!.lines.find((line) => line.title === 'Remove structural wall')).toMatchObject({
          addedFromThread: true,
          reviewNote: expect.stringContaining('possibly excluded work'),
        });
        if (scenario === 'retain_first') expect(drafts[0]!.added).toBeUndefined();
        expect(calls).toBe(2);
      }
    },
  );

  it('gives a possibly excluded socket its own flagged line despite incidental picture detail', async () => {
    const picture = { ...gateLine, title: 'Hang picture', detail: 'above the outdoor socket' };
    const file = fixture(
      'Please quote to hang picture and install outdoor socket, NG9 2AB',
      'hang picture; install outdoor socket',
    );
    const client = new FakeModelClient({
      specialist: () => ({ lines: [picture], missing: ['excluded: install outdoor socket'] }),
    });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    expect(result.error).toBeNull();
    expect(drafts[0]!.lines.map((line) => line.title)).toEqual(['Hang picture', 'Install outdoor socket']);
    expect(drafts[0]!.lines[1]).toMatchObject({
      addedFromThread: true,
      reviewNote: expect.stringContaining('possibly excluded work'),
    });
    for (const line of drafts[0]!.lines) {
      expect(
        [line.title, line.detail, ...(line.assumptions ?? []), ...(line.notIncluded ?? [])].join(' '),
      ).not.toMatch(/possibly excluded|handyman must decide|desk read/i);
    }
  });

  it.each([false, true])('excludes a regulated task described in line detail (retry: %s)', async (retry) => {
    const picture = { ...gateLine, title: 'Hang picture', detail: null };
    const appliance = {
      ...gateLine,
      title: 'Remove old appliance',
      detail: 'Disconnect and remove gas boiler',
    };
    const file = fixture(
      'Please quote to hang picture and remove gas boiler and assemble wardrobe, NG9 2AB',
      'hang picture; remove gas boiler; assemble wardrobe',
    );
    let calls = 0;
    const client = new FakeModelClient({
      specialist: () => {
        calls++;
        return { lines: [...(retry && calls === 1 ? [] : [appliance]), picture], missing: [] };
      },
    });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    expect(result.error).toBeNull();
    expect(drafts[0]!.lines.map((line) => line.title)).toEqual(['Hang picture', 'Assemble wardrobe']);
    expect(calls).toBe(2);
  });

  it.each(['remove gas boiler', 'remove asbestos'])(
    'never restores lexicon-excluded work without a model exclusion: %s',
    async (work) => {
      const picture = { ...gateLine, title: 'Hang picture', detail: null };
      const file = fixture(`Please quote to hang picture and ${work}, NG9 2AB`, `hang picture; ${work}`);
      const client = new FakeModelClient({ specialist: () => ({ lines: [picture], missing: [] }) });
      const { lane: quoting, drafts } = lane();
      const result = await draft(file, client, quoting);
      expect(result.error).toBeNull();
      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.lines.map((line) => line.title)).toEqual(['Hang picture']);
      expect(drafts[0]!.added).toBeUndefined();
    },
  );

  it('does not draft when every requested line is excluded', async () => {
    const file = fixture('Please quote to remove a gas boiler, NG9 2AB', 'remove gas boiler');
    const client = new FakeModelClient({
      specialist: () => ({
        lines: [{ ...gateLine, title: 'Remove gas boiler', detail: null }],
        missing: ['gas or asbestos: remove gas boiler'],
      }),
    });
    const { lane: quoting, drafts } = lane();
    const result = await draft(file, client, quoting);
    expect(result.error).toBeNull();
    expect(drafts).toEqual([]);
    expect(file.job.quoteRef).toBeNull();
  });

  it('a job named in missing for a photo is still a line', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({
      specialist: () => ({ ...tapOnly, missing: ['photo of the side gate latch'] }),
    });
    const file = twoJobFile();
    await draft(file, client, quoting);
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual([
      'Replace kitchen mixer tap',
      'Fix side gate latch',
    ]);
    expect(drafts[0]!.added).toEqual(['Fix side gate latch']);
  });

  it('a line the first reading had and the second look left out is kept', async () => {
    const { lane: quoting, drafts } = lane();
    const shelf = {
      title: 'Put up floating shelf',
      category: 'shelving' as const,
      qty: 1,
      detail: null,
      assumptions: [] as string[],
      notIncluded: [] as string[],
    };
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        /none of your lines covers/.test(user) ? tapAndGate : { ...tapOnly, lines: [shelf] },
    });
    const file = twoJobFile();
    await draft(file, client, quoting);
    expect(drafts[0]!.lines.map((l) => l.title)).toEqual([
      'Replace kitchen mixer tap',
      'Repair side gate latch',
      'Put up floating shelf',
    ]);
    expect(drafts[0]!.added).toBeUndefined();
  });

  it('a job list that names no work, or a job the lines already cover, asks the model nothing more', async () => {
    const { lane: quoting } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = fixture('Hi, my kitchen tap is leaking, NG9 2AB', 'a couple of jobs at home');
    recordFact(file, {
      key: 'job_type',
      value: 'leaking kitchen mixer tap, to be replaced',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    recordFact(file, {
      key: 'scoping_assessment',
      value: JSON.stringify({
        assessment: boundedScope,
        scopeFactIds: scopeFactIds(file),
        evaluatedTurnId: file.turns[0]!.id,
      }),
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    await quote(file, file.turns[0]!, file.parties[0]!, routeOf({ turnKind: 'enquiry' }), client, {
      lane: quoting,
      jobId: 'job-1',
    });
    expect(file.job.quoteRef).toBe('quote-1');
    expect(intakes(client)).toHaveLength(1);
  });

  it('the intake reads the whole thread, including the first of twenty turns', async () => {
    const { lane: quoting } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = fixture(
      'Hi, my kitchen mixer tap is leaking at the base, NG9 2AB',
      'leaking kitchen mixer tap',
    );
    for (let i = 0; i < 20; i++) later(file, `message ${i + 1} about parking and keys`);
    const last = file.turns.at(-1)!;
    await quote(file, last, file.parties[0]!, routeOf(), client, { lane: quoting, jobId: 'job-1' });
    const intake = intakes(client)[0]!;
    expect(intake.user).toContain('customer: Hi, my kitchen mixer tap is leaking at the base, NG9 2AB');
    expect(intake.user).toContain('customer: message 1 about parking and keys');
  });
});

describe('when the draft does and does not run', () => {
  const oneJob = () => fixture('Hi, my kitchen tap is leaking, NG9 2AB', 'leaking kitchen mixer tap');
  const twoLines = {
    ...tapOnly,
    lines: [tapLine, { ...gateLine, title: 'Put up floating shelf', category: 'shelving' as const }],
  };

  it('asks once whether that is everything, and does not draft yet', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => twoLines });
    const file = oneJob();
    const out = await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
    });
    expect(drafts).toEqual([]);
    expect(file.job.quoteRef).toBeNull();
    expect(out.notes).toEqual([{ kind: 'job_list_check' }]);
    expect(out.proposal.nextQuestion).toEqual({ subject: JOB_LIST_SUBJECT, unknowns: [] });
    expect(file.ledger.find((l) => l.subject === JOB_LIST_SUBJECT)?.askCount).toBe(1);
    expect(intakes(client)).toHaveLength(1);
  });

  it('a quiet turn records the ask and puts no question in the reply', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = oneJob();
    const out = await quote(
      file,
      file.turns[0]!,
      file.parties[0]!,
      routeOf({ turnKind: 'promise_of_more' }),
      client,
      { lane: quoting, jobId: 'job-1' },
    );
    expect(drafts).toEqual([]);
    expect(out.notes).toEqual([]);
    expect(out.proposal.nextQuestion).toBeNull();
    expect(file.ledger.find((l) => l.subject === JOB_LIST_SUBJECT)?.askCount).toBe(1);
  });

  it('waits inside the quiet window, then drafts once it has passed, with no new question', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => twoLines });
    const file = oneJob();
    const askedAt = new Date('2026-10-03T10:05:00.000Z');
    await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
      now: () => askedAt,
    });
    const waiting = await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
      now: () => new Date(askedAt.getTime() + 60_000),
    });
    expect(waiting.note).toMatch(/draft waits/);
    expect(intakes(client)).toHaveLength(1);
    expect(drafts).toEqual([]);

    const aged = await quote(
      file,
      file.turns[0]!,
      file.parties[0]!,
      routeOf({ turnKind: 'acknowledgement' }),
      client,
      {
        lane: quoting,
        jobId: 'job-1',
        now: () => new Date(askedAt.getTime() + JOB_LIST_QUIET_MS + 60_000),
      },
    );
    expect(file.job.quoteRef).toBe('quote-1');
    expect(drafts).toHaveLength(1);
    expect(aged.notes).toEqual([{ kind: 'quote_unpriced', drafted: true }]);
  });

  it('a quote that has gone out is not read, and nothing is drafted', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = oneJob();
    file.stage = 'quoted';
    const out = await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
    });
    expect(out.notes).toEqual([{ kind: 'quote_unreadable' }]);
    expect(drafts).toEqual([]);
    expect(client.calls).toEqual([]);
  });

  it('an existing draft is left with the handyman and not priced again', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = oneJob();
    file.job.quoteRef = 'quote-existing';
    const out = await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, {
      lane: quoting,
      jobId: 'job-1',
    });
    expect(out.notes).toEqual([{ kind: 'quote_unpriced', drafted: true }]);
    expect(drafts).toEqual([]);
    expect(client.calls).toEqual([]);
    expect(file.job.quoteRef).toBe('quote-existing');
  });

  it('a job with no full postcode on the file is not drafted, and no model is asked', async () => {
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = fixture('Hi, my kitchen tap is leaking', 'leaking kitchen mixer tap');
    await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, { lane: quoting, jobId: 'job-1' });
    expect(drafts).toEqual([]);
    expect(client.calls).toEqual([]);
    expect(file.job.quoteRef).toBeNull();
  });

  it('holds before any model call when no job is open', async () => {
    const { lane: quoting, drafts } = lane();
    quoting.jobIdOf = () => null;
    const client = new FakeModelClient({ specialist: () => tapOnly });
    const file = oneJob();
    const out = await quote(file, file.turns[0]!, file.parties[0]!, routeOf(), client, { lane: quoting });
    expect(out.proposal.holds).toEqual([
      { reason: 'draft_failed', match: 'no job is open for this conversation' },
    ]);
    expect(drafts).toEqual([]);
    expect(client.calls).toEqual([]);
  });
});

it('drafts all scoped jobs when the customer explicitly wants a price instead of waiting on job-list confirmation', async () => {
  const file = fixture(
    'Replace kitchen mixer tap and repair side gate latch, NG9 2AB. Just need a price.',
    'replace kitchen mixer tap; repair side gate latch',
  );
  const { lane: quoting, drafts } = lane();
  const out = await quote(
    file,
    file.turns[0]!,
    file.parties[0]!,
    routeOf(),
    new FakeModelClient({ specialist: () => tapAndGate }),
    { lane: quoting },
  );
  expect(drafts).toHaveLength(1);
  expect(drafts[0]!.lines).toHaveLength(2);
  expect(out.notes).toEqual([{ kind: 'quote_unpriced', drafted: true }]);
  expect(file.ledger.some((entry) => entry.subject === JOB_LIST_SUBJECT)).toBe(false);
});

describe('the desk drafts a scoped job', () => {
  const intake = {
    lines: [
      {
        title: 'Dripping kitchen mixer tap',
        category: 'plumbing_minor' as const,
        qty: 1,
        detail: null,
        assumptions: [] as string[],
        notIncluded: [] as string[],
      },
    ],
    missing: [] as string[],
  };

  it('drafts on the turn the conversation becomes ready, and the reply still goes', async () => {
    const drafts: DraftInput[] = [];
    const door = new StubDoor({
      quoting: {
        jobIdOf: () => 'job-1',
        draft: {
          draft: async (input) => {
            drafts.push(input);
            return {
              quoteId: 'quote-1',
              versionId: 'version-1',
              created: true,
              estimatorFailed: null,
              lines: [],
            };
          },
        },
      },
      models: {
        router: () => routerReading(),
        specialist: ({ system }) =>
          system.includes('lines of a quote')
            ? intake
            : scopingReading({
                facts: [
                  { key: 'job_type', value: 'dripping kitchen mixer tap' },
                  { key: 'location', value: 'NG7 2RD' },
                ],
                answeredSubjects: ['job', 'postcode'],
              }),
        composer: () => composerWrites('Thanks, that is all I need for now.'),
      },
    });
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'Dripping kitchen mixer tap, NG7 2RD',
    });
    expect(result.decision).toBe('send');
    expect(file.stage).toBe('ready');
    expect(file.job.quoteRef).toBe('quote-1');
    expect(drafts).toHaveLength(1);
    expect(door.models.calls.filter((c) => c.system.includes('lines of a quote'))).toHaveLength(1);
  });

  it('asks the job-list question before it drafts, and the call is not offered on that turn', async () => {
    const drafts: DraftInput[] = [];
    const door = new StubDoor({
      quoting: {
        jobIdOf: () => 'job-1',
        draft: {
          draft: async (input) => {
            drafts.push(input);
            return {
              quoteId: 'quote-1',
              versionId: 'version-1',
              created: true,
              estimatorFailed: null,
              lines: [],
            };
          },
        },
      },
      models: {
        router: () => routerReading(),
        specialist: ({ system }) =>
          system.includes('lines of a quote')
            ? {
                lines: [
                  intake.lines[0],
                  {
                    title: 'Fix side gate latch',
                    category: 'carpentry',
                    qty: 1,
                    detail: null,
                    assumptions: [],
                    notIncluded: [],
                  },
                ],
                missing: [],
              }
            : scopingReading({
                facts: [
                  { key: 'job_type', value: 'dripping kitchen mixer tap; fix side gate latch' },
                  { key: 'location', value: 'NG7 2RD' },
                ],
                answeredSubjects: ['job', 'postcode'],
              }),
        composer: () => composerWrites(JOB_LIST_QUESTION),
      },
    });
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Dripping kitchen mixer tap and the side gate latch, NG7 2RD',
    });
    expect(result.decision).toBe('send');
    expect(received.join(' ')).toContain(JOB_LIST_QUESTION);
    expect(drafts).toEqual([]);
    expect(file.job.quoteRef).toBeNull();
    expect(file.ledger.find((l) => l.subject === JOB_LIST_SUBJECT)?.askCount).toBe(1);
    expect(file.callOffer ?? null).toBeNull();
  });

  it('a customer saying "yes go ahead" while scoping drafts nothing, and is held for a person', async () => {
    const drafts: DraftInput[] = [];
    const door = new StubDoor({
      quoting: {
        jobIdOf: () => 'job-1',
        draft: {
          draft: async (input) => {
            drafts.push(input);
            return {
              quoteId: 'quote-1',
              versionId: 'version-1',
              created: true,
              estimatorFailed: null,
              lines: [],
            };
          },
        },
      },
      models: {
        router: ({ user }) =>
          /go ahead/.test(user)
            ? routerReading({
                intent: 'accepting_in_chat',
                asks: [{ intent: 'accepting_in_chat', words: 'yes go ahead' }],
                turnKind: 'answer',
              })
            : routerReading(),
        specialist: ({ system }) =>
          system.includes('lines of a quote')
            ? intake
            : scopingReading({
                facts: [{ key: 'job_type', value: 'dripping kitchen mixer tap' }],
                answeredSubjects: ['job'],
              }),
        composer: () => composerWrites("Thanks. What's the postcode for the job?"),
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen mixer tap is dripping' });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'yes go ahead' });
    expect(file.stage).toBe('scoping');
    expect(drafts).toEqual([]);
    expect(file.job.quoteRef).toBeNull();
    expect(door.models.calls.filter((c) => c.system.includes('lines of a quote'))).toEqual([]);
    const held = file.held.find((i) => i.reason.startsWith('no_lane: the quoting lane'));
    expect(held?.asked).toMatch(/go ahead/);
  });

  it('drafts on the clock two quiet hours later and sends nothing', async () => {
    const file = fixture('Dripping kitchen mixer tap, NG7 2RD', 'dripping kitchen mixer tap');
    file.job.type = 'dripping kitchen mixer tap';
    file.job.location = 'NG7 2RD';
    const askedAt = new Date('2026-10-03T10:05:00.000Z');
    const asked = ask(file, JOB_LIST_SUBJECT, { now: () => askedAt });
    if (!asked.ok) throw new Error(asked.reason);
    const drafts: DraftInput[] = [];
    let sends = 0;
    const desk = new Desk({
      now: () => new Date(askedAt.getTime() + JOB_LIST_QUIET_MS + 60_000),
      gate: {
        send: async () => {
          sends += 1;
          throw new Error('the clock must not send');
        },
      },
      client: new FakeModelClient({ specialist: () => intake }),
      quoting: {
        jobIdOf: () => 'job-1',
        draft: {
          draft: async (input) => {
            drafts.push(input);
            return {
              quoteId: 'quote-1',
              versionId: 'version-1',
              created: true,
              estimatorFailed: null,
              lines: [],
            };
          },
        },
      },
    });
    const result = await desk.clockPass(file);
    expect(sends).toBe(0);
    expect(result.decision).toBe('none');
    expect(result.delivered).toBe(false);
    expect(result.bubbles).toEqual([]);
    expect(drafts).toHaveLength(1);
    expect(file.job.quoteRef).toBe('quote-1');
  });
});

describe('timeframe handoff before matching', () => {
  it('hands the captured customer fact to the drafter without making it a pricing prerequisite', async () => {
    const file = fixture(
      'Kitchen tap leaking, NG9 2AB. This is urgent.',
      'replace leaking kitchen mixer tap',
    );
    const fact = recordFact(file, {
      key: 'customer_timeframe',
      value: JSON.stringify({ urgency: 'urgent', byDate: null, label: 'This is urgent.' }),
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    if (!fact.ok) throw new Error(fact.reason);
    const { lane: quoting, drafts } = lane();
    await quote(
      file,
      file.turns[0]!,
      file.parties[0]!,
      routeOf(),
      new FakeModelClient({ specialist: () => tapOnly }),
      { lane: quoting, jobId: 'job-1' },
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.customerTimeframeFact).toEqual(fact.value);
    expect(file.job.quoteRef).toBe('quote-1');
  });
});

it.each(['reason', 'metadata'] as const)(
  'resumes legacy quoting after Ben releases a scope review recorded by %s',
  async (representation) => {
    const file = fixture('Please quote for my kitchen tap, NG7 2RD.', 'dripping kitchen mixer tap');
    file.stage = 'ready';
    const source = file.turns[0]!;
    file.scopeReviewTurnId = source.id;
    const held = holdItem(file, {
      asked: 'Review the corrected tap scope',
      reason:
        representation === 'reason'
          ? `scope_changed:${source.id}: review current work`
          : 'Review quoted work',
      approver: { kind: 'human', id: 'ben' },
      missing: { kind: 'row', name: 'the current scope and quote version' },
      turnId: source.id,
    });
    if (!held.ok) throw Error(held.reason);
    if (representation === 'metadata')
      held.value.scopeReview = { jobId: 'job-1', sourceTurnId: source.id, versionIds: ['version-history'] };
    const { lane: quoting, drafts } = lane();
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'quote_request',
          proposedStage: 'ready',
          asks: [{ intent: 'quote_request', words: 'Please prepare the quote.' }],
        }),
      specialist: ({ system }) =>
        system.includes('lines of a quote') ? tapOnly : scopingReading({ facts: [], answeredSubjects: [] }),
      composer: () => composerWrites('Thanks, the quote is being prepared.'),
    });
    const desk = new Desk({
      client,
      quoting,
      gate: new RecordingGate(),
      now: () => new Date('2026-10-03T10:10:00Z'),
    });
    await desk.handleTurn(file, later(file, 'Please prepare the quote.'));
    expect(drafts).toHaveLength(0);
    const released = releaseItem(
      file,
      held.value.id,
      held.value.approver,
      'The corrected scope has been reconciled.',
    );
    expect(released.ok).toBe(true);
    await desk.handleTurn(file, later(file, 'Please prepare the quote now.'));
    expect(drafts).toHaveLength(1);
    expect(file.scopeReviewTurnId).toBe(source.id);
  },
);

it('settles a quote chase with the delivered draft-progress receipt', async () => {
  const file = fixture('Kitchen tap, NG7 2RD.', 'dripping kitchen mixer tap');
  file.stage = 'ready';
  file.job.quoteRef = 'quote-existing';
  const { lane: quoting, drafts } = lane();
  const desk = new Desk({
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'chasing_quote',
          proposedStage: 'ready',
          asks: [{ intent: 'chasing_quote', words: 'Any news on the quote?' }],
        }),
      composer: () => composerWrites('Thanks for checking.'),
    }),
    quoting,
    gate: new RecordingGate(),
    now: () => new Date('2026-10-03T10:10:00Z'),
  });
  const result = await desk.handleTurn(file, later(file, 'Any news on the quote?'));
  expect(result.delivered).toBe(true);
  expect(result.bubbles.map((bubble) => bubble.text).join(' ')).toContain("We've put your quote together.");
  expect(drafts).toHaveLength(0);
  expect(file.requests).toEqual([
    expect.objectContaining({
      intent: 'chasing_quote',
      outcome: 'answered',
      evidenceId: result.landedTurnId,
    }),
  ]);
});
