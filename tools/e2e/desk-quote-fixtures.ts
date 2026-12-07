/**
 * An invented customer with one job still to be quoted and the message that asked for it, for Ben to
 * quote on the desk, and a vetted handyman for it: with none the sent quote waits on his queue. The
 * skill is its own, so no other journey's job reaches this handyman.
 */
import { randomUUID } from 'node:crypto';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { ensureConversation } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { seedFixtureCustomer } from '@handy-os/api/testing';
import { createCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addIdentifier } from '@handy-os/identity';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { eq } from 'drizzle-orm';

const SKILL = 'desk-quote';

export const DESK_QUOTE_MESSAGE =
  'Hi, the back door has dropped and catches at the bottom. Could you also put up two shelves in the alcove? The wall is brick.';

const INTAKE = {
  lines: [
    {
      title: 'Rehang the back door',
      category: 'door_fitting',
      qty: 1,
      detail: 'It has dropped and catches at the bottom',
      assumptions: ['The frame is sound'],
      notIncluded: [],
    },
    {
      title: 'Put up two shelves in the alcove',
      category: 'shelving',
      qty: 2,
      detail: 'Brick wall',
      assumptions: [],
      notIncluded: ['Painting'],
    },
  ],
  missing: [],
};

const line = (
  over: Pick<QuoteAgentOutput['lines'][number], 'description' | 'hours' | 'category'> &
    Partial<QuoteAgentOutput['lines'][number]>,
): QuoteAgentOutput['lines'][number] => ({
  line_key: null,
  materials: [],
  confidence: 0.9,
  assumptions: [],
  not_included: [],
  ...over,
});

const answer = (lines: QuoteAgentOutput['lines']): QuoteAgentOutput => ({
  lines,
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'The back door is rehung and two shelves go up in the alcove.',
  headline: 'Back door fixed, shelves up',
  job_top_line: 'Back door rehung and two alcove shelves put up',
});

const DRAFT = answer([
  line({
    line_key: 'line_1',
    description: 'Rehang the back door so it closes freely',
    hours: 1.5,
    category: 'door_fitting',
    assumptions: ['The frame is sound'],
    scope_steps: ['Take the door off', 'Reset the hinges', 'Check it closes'],
  }),
  line({
    line_key: 'line_2',
    description: 'Put up two shelves in the alcove',
    hours: 2,
    category: 'shelving',
    materials: [{ ref: 'sku:MAT-PLUGS-BROWN', quantity: 1 }],
    not_included: ['Painting'],
  }),
]);

const FILLED = answer([
  line({ description: 'Oil the side gate hinges', hours: 0.5, category: 'general_fixing' }),
]);

/** Handy's scripted answers: reading Quinn's message, drafting it, and filling in the job Ben types. */
export const deskQuoteModel = () =>
  new FakeModelClient({
    specialist: ({ user }) => {
      if (user.includes('Thread, oldest first')) return INTAKE;
      return user.includes('oil the side gate') ? FILLED : DRAFT;
    },
  });

export async function seedDeskQuoteJob(db: Database, business: SeededBusiness, now: Date) {
  const handyman = await addTestHandyman(db, business, { skills: [SKILL], displayName: 'Dana Example', now });
  // Vetted the day before: the price writer judges who is vetted by `Date`, which the e2e server
  // holds at its first instant, earlier than any `now` it hands a fixture.
  await withBusiness(db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('fixtures') },
      new Date(now.getTime() - 86_400_000),
    ),
  );
  const customerPartyId = await seedFixtureCustomer(db, business, 'Quinn Example');
  await withBusiness(db, business, (scope) =>
    addIdentifier(scope, {
      partyId: customerPartyId,
      address: { kind: 'phone_e164', value: '+447700900177' },
      source: 'seed',
      by: systemActor('fixtures'),
    }),
  );
  const jobId = await addTestJob(db, business, { customerPartyId, skills: [SKILL], postcode: 'NG1 1AA' });
  await withBusiness(db, business, async (scope) => {
    const by = systemActor('fixtures');
    const { conversationId } = await ensureConversation(scope, customerPartyId, by);
    const { file } = openConversation(
      { personId: customerPartyId, text: DESK_QUOTE_MESSAGE },
      { now: () => now, newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    file.job.type = 'back door and shelves';
    file.job.location = 'NG1 1AA';
    await createCaseFile(scope, { file, conversationId, partyId: customerPartyId, jobId, by });
  });
  await seedPastCustomer(db, business);
  return { jobId };
}

/** Someone whose one job is finished, so the only way to quote them again is to start a new job. */
async function seedPastCustomer(db: Database, business: SeededBusiness) {
  const customerPartyId = await seedFixtureCustomer(db, business, 'Marlow Example');
  await withBusiness(db, business, (scope) =>
    addIdentifier(scope, {
      partyId: customerPartyId,
      address: { kind: 'phone_e164', value: '+447700900178' },
      source: 'seed',
      by: systemActor('fixtures'),
    }),
  );
  const jobId = await addTestJob(db, business, {
    customerPartyId,
    skills: [SKILL],
    postcode: 'NG1 1AA',
    title: 'Fit a letterbox',
  });
  await withBusiness(db, business, async (scope) => {
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('fixtures'),
      subjectId: jobId,
      payload: { from: 'enquiry', to: 'done' },
      idempotencyKey: `fixtures:done:${jobId}`,
      jobId,
    });
  });
}
