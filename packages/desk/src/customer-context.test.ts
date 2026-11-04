/**
 * The customer context block on the case file (the segmentation design, slice 1): what a said signal
 * must be to be kept, what code observes from the record, how a reading is numbered, and, over the
 * embedded test Postgres, the `case.context_read` event a changed reading records beside its save and
 * Ben's mark. Invented people and drama-range numbers only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CONTEXT_NEED,
  CONTEXT_PROPERTY,
  CONTEXT_SIGNAL_KINDS,
  ContextReadPayload,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { CUSTOMER_CONTEXT_RULES } from '@handy-os/domain';
import { recordFact, recordRoute, type CaseFile } from './case-file';
import { markCustomerContext } from './context-marks';
import { pictureOf, recordCustomerPicture } from './customer-picture';
import {
  customerContextView,
  observedContextSignals,
  readCaseContext,
  recordSaidContext,
} from './customer-context';
import { createCaseFile, loadCaseFile, openEnquiryJob, saveCaseFile } from './database-store';
import { customerSays, openConversation } from './testing';

const TEST = systemActor('test');
const NOW = new Date('2026-10-30T10:00:00Z');
const deps = { now: () => NOW };

function conversation(text: string) {
  const { file, turn } = openConversation({ text, at: NOW.toISOString() }, deps);
  return { file, turn };
}

describe('the vocabularies and the rules', () => {
  it('name only kinds and values the closed vocabularies hold', () => {
    const kinds: readonly string[] = CONTEXT_SIGNAL_KINDS;
    for (const rule of CUSTOMER_CONTEXT_RULES.rules) {
      expect(kinds, rule.kind).toContain(rule.kind);
      expect((rule.axis === 'property' ? CONTEXT_PROPERTY : CONTEXT_NEED) as readonly string[]).toContain(
        rule.value,
      );
    }
    expect(CUSTOMER_CONTEXT_RULES.property).toEqual(CONTEXT_PROPERTY);
    expect(CUSTOMER_CONTEXT_RULES.need).toEqual(CONTEXT_NEED);
    expect(kinds).toContain(CUSTOMER_CONTEXT_RULES.override);
  });

  it('have no kind that could hold something about the person', () => {
    for (const kind of CONTEXT_SIGNAL_KINDS)
      expect(kind.split('_'), kind).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^(?:age|aged|sex|gender|health|disabled|disability|family|alone|religion|ethnicity|nationality|pregnant|married|old|older)$/,
          ),
        ]),
      );
  });
});

describe('a said signal', () => {
  it("is kept with the customer's own words from the message it cites", () => {
    const { file, turn } = conversation('Hi, my tenant says the bathroom fan has stopped working');
    expect(
      recordSaidContext(
        file,
        [{ kind: 'says_lets_property', quote: 'my tenant says', confidence: 0.95, turnId: turn.id }],
        deps,
      ),
    ).toEqual([]);
    expect(file.context!.signals).toEqual([
      expect.objectContaining({
        kind: 'says_lets_property',
        quote: 'my tenant says',
        confidence: 0.95,
        by: 'agent:lead',
      }),
    ]);
  });

  it('is refused when its kind is outside the said vocabulary, or its words are not the customer’s', () => {
    const { file, turn } = conversation('my rental in NG7 needs a new fence panel');
    const left = recordSaidContext(
      file,
      [
        { kind: 'age_of_customer', quote: 'my rental', confidence: 0.95, turnId: turn.id },
        { kind: 'staff_set', quote: 'my rental', confidence: 0.95, turnId: turn.id },
        { kind: 'says_lets_property', quote: 'my buy-to-let', confidence: 0.95, turnId: turn.id },
        { kind: 'says_lets_property', quote: 'x'.repeat(121), confidence: 0.95, turnId: turn.id },
        { kind: 'says_lets_property', quote: 'my rental', confidence: 0.95, turnId: 'turn_elsewhere' },
      ],
      deps,
    );
    expect(left).toHaveLength(5);
    expect(file.context!.signals).toEqual([]);
  });

  it('relative-helping: keeps nothing that says something about the person', () => {
    const { file, turn } = conversation(
      "It's my mum's flat, she's 82 and lives on her own, the kitchen tap drips",
    );
    const left = recordSaidContext(
      file,
      [
        { kind: 'says_own_home', quote: "It's my mum's flat", confidence: 0.95, turnId: turn.id },
        {
          kind: 'asks_about_vetting',
          quote: "she's 82 and lives on her own",
          confidence: 0.95,
          turnId: turn.id,
        },
      ],
      deps,
    );
    expect(left.join(' ')).toMatch(/says something about the person/);
    expect(file.context!.signals).toEqual([]);
    const reading = readCaseContext(file, deps)!;
    expect([reading.property.value, reading.need.value]).toEqual(['unknown', 'none']);
    expect(JSON.stringify(file.context)).not.toMatch(/82|mum|\bown\b/);
  });

  it("is replaced by the next pass, so a customer's correction is read at once", () => {
    const { file, turn } = conversation('The property needs the gutter cleared');
    recordSaidContext(
      file,
      [{ kind: 'says_lets_property', quote: 'The property', confidence: 0.95, turnId: turn.id }],
      deps,
    );
    expect(readCaseContext(file, deps)!.property.value).toBe('landlord');
    const later = customerSays(file, "Sorry, it's my own flat actually", {}, deps);
    recordSaidContext(
      file,
      [{ kind: 'says_own_home', quote: "it's my own flat", confidence: 0.95, turnId: later.id }],
      deps,
    );
    const reading = readCaseContext(file, deps)!;
    expect(reading.property).toEqual({ value: 'own_home', confidence: 0.95, decided: true });
    expect(reading.n).toBe(2);
  });
  it('clears earlier said evidence when the next pass reads none', () => {
    const { file, turn } = conversation('my tenant says the fan stopped');
    recordSaidContext(
      file,
      [{ kind: 'says_lets_property', quote: 'my tenant says', confidence: 0.95, turnId: turn.id }],
      deps,
    );
    expect(readCaseContext(file, deps)!.property.value).toBe('landlord');
    customerSays(file, "Sorry, I pasted someone else's enquiry", {}, deps);
    recordSaidContext(file, [], deps);
    const reading = readCaseContext(file, deps)!;
    expect(reading.property).toEqual({ value: 'unknown', confidence: 0, decided: false });
    expect(reading.n).toBe(2);
    expect(file.context!.signals).toEqual([]);
  });
});

describe('what code observes', () => {
  it('reads a company, a company email by its class only, a list, an urgent timeframe and a haggle', () => {
    const { file, turn } = conversation('Can you quote for a few jobs at our office');
    file.parties[0]!.companyName = 'Example Lettings Ltd';
    file.parties[0]!.channels.push({
      kind: 'email',
      address: 'desk@example-lettings.invalid',
      lastInboundAt: null,
    } as never);
    const fact = (key: string, value: string) =>
      recordFact(file, { key, value, source: { kind: 'thread', turnId: turn.id }, by: 'agent:lead' }, deps);
    fact('category', 'odd_jobs');
    fact('job_type', 'fit curtain pole; hang picture; repair dripping tap; rehang wardrobe door');
    fact(
      'customer_timeframe',
      JSON.stringify({ urgency: 'urgent', byDate: null, label: 'as soon as you can' }),
    );
    recordRoute(
      file,
      {
        turnId: turn.id,
        intent: null,
        lanes: [],
        exceptions: [],
        nets: [],
        reason: null,
        priceNegotiation: true,
      },
      deps,
    );
    const observed = observedContextSignals(file, NOW.toISOString());
    expect(Object.fromEntries(observed.map((s) => [s.kind, s.value]))).toEqual({
      company_name_given: true,
      company_email_domain: true,
      jobs_listed: 4,
      timeframe_urgent: true,
      router_price_negotiation: true,
    });
    expect(observed.every((s) => s.quote === null)).toBe(true);
    expect(JSON.stringify(observed)).not.toMatch(/example-lettings|Example Lettings/);
  });

  it('reads nothing from a single job', () => {
    const { file, turn } = conversation('fence panel down, how much');
    recordFact(
      file,
      {
        key: 'job_type',
        value: 'replace fence panel',
        source: { kind: 'thread', turnId: turn.id },
        by: 'agent:lead',
      },
      deps,
    );
    expect(observedContextSignals(file, NOW.toISOString())).toEqual([]);
    const reading = readCaseContext(file, deps)!;
    expect(reading).toMatchObject({
      n: 1,
      property: { value: 'unknown', decided: false },
    });
  });
});

describe('the reading', () => {
  it('counts up only when what it reads changes', () => {
    const { file } = conversation('the back door is sticking');
    expect(readCaseContext(file, deps)?.n).toBe(1);
    expect(readCaseContext(file, deps)).toBeNull();
    expect(file.context!.reading!.n).toBe(1);
  });

  it("shows Ben the customer's words first, then what code saw", () => {
    const { file, turn } = conversation('my tenant will let you in, the shower is leaking');
    file.parties[0]!.companyName = 'Example Homes';
    recordSaidContext(
      file,
      [
        {
          kind: 'says_tenant_will_give_access',
          quote: 'my tenant will let you in',
          confidence: 0.95,
          turnId: turn.id,
        },
      ],
      deps,
    );
    readCaseContext(file, deps);
    const view = customerContextView(file);
    expect(view.reading).toMatchObject({ n: 1, property: 'unknown' });
    expect(view.evidence.map((e) => e.kind).sort()).toEqual([
      'company_name_given',
      'says_tenant_will_give_access',
    ]);
  });
});

describe('recorded', () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;
  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
  });
  afterAll(() => t.close());
  const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) =>
    withBusiness(t.db, seeded.first, work);

  async function keptCase(text: string, partyId: string) {
    const { file, turn } = openConversation(
      { personId: partyId, text, at: NOW.toISOString() },
      { ...deps, newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    const stored = await inBusiness(async (scope) => {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
      return createCaseFile(scope, {
        file,
        conversationId: seeded.first.conversationId,
        partyId,
        jobId,
        by: TEST,
      });
    });
    return { stored, turn };
  }
  const events = (caseFileId: string, type: string) =>
    t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where subject_id = $1 and type = $2 order by seq`,
      [caseFileId, type],
    );
  const save = (file: CaseFile) =>
    inBusiness(async (scope) => {
      const held = (await loadCaseFile(scope, file.id))!;
      return saveCaseFile(scope, { ...held, file }, { by: TEST });
    });

  it('records a changed reading once, with axis values and bands and never a quote', async () => {
    const { stored, turn } = await keptCase(
      'Hi, my tenant says the bathroom fan has stopped',
      seeded.first.parties.customer,
    );
    const { file } = stored;
    recordSaidContext(
      file,
      [{ kind: 'says_lets_property', quote: 'my tenant says', confidence: 0.95, turnId: turn.id }],
      deps,
    );
    readCaseContext(file, deps);
    await save(file);
    await save(file);
    const read = await events(file.id, 'case.context_read');
    expect(read.map((e) => e.payload)).toEqual([
      {
        reading: 1,
        property: 'landlord',
        propertyBand: 'high',
        need: 'none',
        needBand: 'low',
        rulesVersion: 2,
      },
    ]);
    expect(JSON.stringify(read)).not.toMatch(/tenant says/);
    expect(() => ContextReadPayload.parse({ ...read[0]!.payload, quote: 'my tenant says' })).toThrow();
  });

  it("records Ben's mark, and a wrong one overrides the evidence and reads the case again", async () => {
    const { stored, turn } = await keptCase(
      'The property in NG7 needs a new tap',
      seeded.first.parties.tenant,
    );
    const { file } = stored;
    recordSaidContext(
      file,
      [{ kind: 'says_lets_property', quote: 'The property in NG7', confidence: 0.95, turnId: turn.id }],
      deps,
    );
    readCaseContext(file, deps);
    await save(file);
    const ben = partyActor(seeded.first.parties.operator);
    const mark = (body: { reading: number; verdict: 'right' | 'wrong'; property?: 'own_home' }) =>
      inBusiness((scope) => markCustomerContext(scope, { jobId: stored.jobId!, ...body, by: ben, at: NOW }));
    expect(await mark({ reading: 7, verdict: 'right' })).toEqual({ ok: false, reason: 'reading_moved_on' });
    const right = await mark({ reading: 1, verdict: 'right' });
    expect(right).toMatchObject({
      ok: true,
      view: { mark: { verdict: 'right' }, reading: { n: 1, property: 'landlord' } },
    });
    const wrong = await mark({ reading: 1, verdict: 'wrong', property: 'own_home' });
    expect(wrong).toMatchObject({
      ok: true,
      view: { reading: { n: 2, property: 'own_home', propertyBand: 'high' } },
    });
    expect((await events(file.id, 'case.context_marked')).map((e) => e.payload)).toEqual([
      { reading: 1, verdict: 'right' },
      { reading: 1, verdict: 'wrong', property: 'own_home' },
    ]);
    expect((await events(file.id, 'case.context_read')).map((e) => e.payload.reading)).toEqual([1, 2]);
  });

  it('retains a wrong/property-not-known mark when old customer evidence is replayed', async () => {
    const { stored, turn } = await keptCase('My rental', seeded.first.parties.customer);
    const proposal = {
      turnId: turn.id,
      dimension: 'property' as const,
      value: 'landlord',
      quote: 'My rental',
      basis: 'said' as const,
      polarity: 'asserted' as const,
      speaker: 'customer' as const,
      message: 1,
    };
    recordSaidContext(
      stored.file,
      [{ kind: 'says_lets_property', quote: 'My rental', confidence: 1, turnId: turn.id }],
      deps,
    );
    recordCustomerPicture(stored.file, [proposal], deps);
    readCaseContext(stored.file, deps);
    await save(stored.file);
    const reading = customerContextView(stored.file).reading!.n;
    expect(
      await inBusiness((scope) =>
        markCustomerContext(scope, {
          jobId: stored.jobId!,
          reading,
          verdict: 'wrong',
          property: 'unknown',
          by: partyActor(seeded.first.parties.operator),
          at: NOW,
        }),
      ),
    ).toMatchObject({ ok: true });
    const held = (await inBusiness((scope) => loadCaseFile(scope, stored.file.id)))!;
    const unknown = structuredClone(pictureOf(held.file));
    expect(unknown.facts.find((fact) => fact.dimension === 'property')).toMatchObject({
      value: null,
      status: 'unknown',
      basis: 'staff_set',
    });
    customerSays(held.file, 'Thanks', {}, deps);
    recordCustomerPicture(held.file, [proposal], deps);
    recordCustomerPicture(held.file, [proposal], deps);
    expect(pictureOf(held.file)).toEqual(unknown);
    const later = customerSays(held.file, 'This is my own home', {}, deps);
    recordCustomerPicture(
      held.file,
      [{ ...proposal, turnId: later.id, value: 'own_home', quote: 'my own home' }],
      deps,
    );
    expect(pictureOf(held.file).facts.find((fact) => fact.dimension === 'property')).toMatchObject({
      value: 'own_home',
      status: 'confirmed',
      basis: 'said',
    });
  });

  it('refuses a mark before there is a reading, and has nothing to mark on a job with no case', async () => {
    const { stored } = await keptCase('Can you fix a shelf', seeded.first.parties.landlordAgent);
    const ben = partyActor(seeded.first.parties.operator);
    expect(
      await inBusiness((scope) =>
        markCustomerContext(scope, { jobId: stored.jobId!, reading: 1, verdict: 'right', by: ben, at: NOW }),
      ),
    ).toEqual({ ok: false, reason: 'no_reading' });
    expect(
      await inBusiness((scope) =>
        markCustomerContext(scope, { jobId: randomUUID(), reading: 1, verdict: 'right', by: ben, at: NOW }),
      ),
    ).toBeNull();
  });
});
