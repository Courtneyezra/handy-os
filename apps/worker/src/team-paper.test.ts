/**
 * Intent: HAO-1122's follow-up (HAO-2039): when a handyman the team skill asked for a paper sends a
 * photo of his renewed insurance certificate or Gas Safe card back, it is read and his paperwork status
 * follows. The cases that would do harm are tested hardest: a certificate that is not his, not later
 * or absurdly far off (his file stays as it was), a photo from a handyman nobody asked, a tool the
 * founder set to never (nothing read), a photo read twice, and a Gas Safe card, which only Ben's
 * register check makes count. The photo model is a scripted reading; every date, line and count is
 * typed here, not read from the code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { paperworkAskWords, partyActor, systemActor, type PaperReading } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { demoteAction, readClockActions } from '@handy-os/desk';
import { decideGasCard, prepareGasCardPhoto, sendGasCard } from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';
import { workDeskQueue } from './desk-worker';
import { runTeam } from './team';
import { paperMedia, teamFixtures } from './team-fixtures';
import { readReturnedPaper } from './team-paper';

const DAY = 24 * 60 * 60_000;
const BEN = systemActor('test');
const NOW = new Date('2027-03-01T10:00:00Z');
/** Five minutes after the ask: he answers it. */
const REPLY = new Date(NOW.getTime() + 5 * 60_000);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let media: ReturnType<typeof paperMedia>;
let fixtures: ReturnType<typeof teamFixtures>;

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  media = paperMedia();
  fixtures = teamFixtures(t, business, () => NOW);
});
afterEach(() => t.close());

/** The photo model, answering each photo in turn with the next reading. */
function reads(...readings: (Partial<PaperReading> & { confidence?: 'low' | 'medium' | 'high' })[]) {
  let n = 0;
  return vi.fn(async (_call: DescribeCall): Promise<DescribeResult> => {
    const { confidence = 'high', ...paper } = readings[Math.min(n++, readings.length - 1)]!;
    return {
      ok: true,
      description: 'A paper held up to the camera.',
      confidence,
      paper: { paper: 'insurance', holder: null, endsOn: null, side: null, licence: null, ...paper },
      model: 'scripted-vision',
      usage: null,
      durationMs: 1,
    };
  });
}

const read = (turnId: string, describe: ReturnType<typeof reads>, at = REPLY) =>
  readReturnedPaper(t.db, business, { turnId }, at, { gate: { providers }, media, describe });

const wires = () =>
  providers.messaging.sent.filter((m) => m.to.includes(business.contractorPhone)).map((m) => m.body);
const insuredUntil = async () =>
  (
    await t.admin<{ insured_until: string }>(
      `select insured_until::text from contractor_profiles where business_id = $1 and party_id = $2`,
      [business.businessId, business.parties.contractor],
    )
  )[0]!.insured_until;
const teamEvents = async (type: string) =>
  (
    await t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where business_id = $1 and type = $2 and actor = 'system:team' order by seq`,
      [business.businessId, type],
    )
  ).map((row) => row.payload);

/** His insurance ends in 20 days, his window is open, and the skill has asked him for the certificate. */
async function askedForInsurance() {
  await fixtures.insuredUntil('2027-03-21');
  await fixtures.handymanWrites(NOW);
  await runTeam(t.db, business, { gate: { providers } }, { now: NOW });
  expect(wires()).toHaveLength(1);
}

/** The team skill's own tests own the ask's words; here it only has to have gone first. */
const ASK = paperworkAskWords('Test', ['insurance']);
const REFUSED =
  'Thanks Test. We could not take that photo as your renewed insurance certificate. Please send a clear photo of the whole certificate, in your name and showing the date it ends.';

describe('a renewed insurance certificate sent back', () => {
  it('becomes his insured-until day, keeps his status as clear and tells him the day, once', async () => {
    await askedForInsurance();
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    const describe = reads({ holder: 'Test Handyman', endsOn: '2028-03-20' });
    expect(await read(turnId, describe)).toBe('insurance_taken');
    expect(await insuredUntil()).toBe('2028-03-20');
    expect((await teamEvents('team.paperwork_status')).map((p) => p.status)).toEqual(['expiring', 'clear']);
    expect(await teamEvents('team.paper_read')).toEqual([
      { partyId: business.parties.contractor, paper: 'insurance', side: null, outcome: 'insurance_taken' },
    ]);
    expect(wires()).toEqual([
      ASK,
      'Thanks Test, we have updated your insurance on file: it now runs until 20 March 2028.',
    ]);
    // The photo was copied into the store and read from there, once: a second run reads and sends nothing.
    expect(describe.mock.calls[0]![0]).toMatchObject({ kind: 'image', purpose: 'team_paper' });
    expect(await media.store.get(describe.mock.calls[0]![0].path)).not.toBeNull();
    expect(await read(turnId, describe)).toBe('skipped');
    expect(describe).toHaveBeenCalledTimes(1);
    expect(wires()).toHaveLength(2);
  });

  it('is queued when the desk sets his message aside, as it answers customers only', async () => {
    await askedForInsurance();
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    const client = new FakeModelClient({ router: () => routerReading() });
    // A minute on, past the desk's quiet wait for more messages.
    const pass = await workDeskQueue(t.db, business, {
      providers,
      now: () => new Date(REPLY.getTime() + 60_000),
      desk: { client },
    });
    expect(pass.turns.find((turn) => turn.turnId === turnId)?.outcome).toEqual({
      outcome: 'skipped',
      reason: 'not_a_customer',
    });
    expect(
      await t.admin(
        `select type, payload from queue.jobs where business_id = $1 and type = 'team.paper_returned'`,
        [business.businessId],
      ),
    ).toEqual([{ type: 'team.paper_returned', payload: { turnId } }]);
  });

  it.each([
    ['in another name', { holder: 'Jones Roofing Ltd', endsOn: '2028-03-20' }, 'not_his'],
    ['ending on the day already on file', { holder: 'T Handyman', endsOn: '2027-03-21' }, 'not_later'],
    ['ending more than 18 months off', { holder: 'Test Handyman', endsOn: '2029-03-20' }, 'too_far'],
    [
      'read with low confidence',
      { holder: 'Test Handyman', endsOn: '2028-03-20', confidence: 'low' as const },
      'unreadable',
    ],
  ])('%s leaves his file as it was and asks him once for a clear photo', async (_case, reading, outcome) => {
    await askedForInsurance();
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    const describe = reads(reading);
    expect(await read(turnId, describe)).toBe(outcome);
    expect(await insuredUntil()).toBe('2027-03-21');
    expect(await teamEvents('team.insurance_taken')).toEqual([]);
    expect((await teamEvents('team.paper_read')).map((p) => p.outcome)).toEqual([outcome]);
    expect(wires()).toEqual([ASK, REFUSED]);
    // The queue trying the message again reads and sends nothing more.
    expect(await read(turnId, describe)).toBe('skipped');
    expect(describe).toHaveBeenCalledTimes(1);
    expect(wires()).toEqual([ASK, REFUSED]);
  });

  it('answers a message of several photos once, taking the certificate among them', async () => {
    await askedForInsurance();
    const turnId = await fixtures.handymanSendsPhotos(2, REPLY);
    const describe = reads({ paper: 'other' }, { holder: 'Test Handyman', endsOn: '2028-03-20' });
    expect(await read(turnId, describe)).toBe('insurance_taken');
    expect((await teamEvents('team.paper_read')).map((p) => p.outcome)).toEqual([
      'unreadable',
      'insurance_taken',
    ]);
    expect(wires()).toEqual([
      ASK,
      'Thanks Test, we have updated your insurance on file: it now runs until 20 March 2028.',
    ]);
  });
});

describe('what is never read', () => {
  it('a photo from a handyman the skill never asked, though his insurance is ending', async () => {
    await fixtures.insuredUntil('2027-03-21');
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    const describe = reads({ holder: 'Test Handyman', endsOn: '2028-03-20' });
    expect(await read(turnId, describe)).toBe('skipped');
    expect(describe).not.toHaveBeenCalled();
    expect(await insuredUntil()).toBe('2027-03-21');
  });

  it('a photo he sent before the ask', async () => {
    await fixtures.insuredUntil('2027-03-21');
    const turnId = await fixtures.handymanSendsPhotos(1, new Date(NOW.getTime() - 60_000));
    await runTeam(t.db, business, { gate: { providers } }, { now: NOW });
    const describe = reads({ holder: 'Test Handyman', endsOn: '2028-03-20' });
    expect(await read(turnId, describe)).toBe('skipped');
    expect(describe).not.toHaveBeenCalled();
  });

  it('anything, once the founder sets the tool to never', async () => {
    await askedForInsurance();
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'take_returned_paper', segment: null, by: BEN, at: NOW }),
    );
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    const describe = reads({ holder: 'Test Handyman', endsOn: '2028-03-20' });
    expect(await read(turnId, describe)).toBe('skipped');
    expect(describe).not.toHaveBeenCalled();
    expect(wires()).toEqual([ASK]);
  });
});

describe('a Gas Safe card sent back', () => {
  /** He holds a card Ben checked, whose registration ends in 19 days, and the skill has asked him for it. */
  async function askedForGasCard() {
    const partyId = business.parties.contractor;
    const sides: string[] = [];
    for (const side of ['front', 'back']) {
      const bytes = new TextEncoder().encode(`invented ${side} of his old card`);
      const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
      const { documentId } = await withBusiness(t.db, business, (scope) =>
        prepareGasCardPhoto(
          scope,
          {
            partyId,
            contentType: 'image/jpeg',
            byteLength: bytes.byteLength,
            sha256,
            by: partyActor(partyId),
          },
          media.store,
        ),
      );
      await media.store.put(
        `${business.businessId}/party/${partyId}/gas_safe_card/${sha256}`,
        bytes,
        'image/jpeg',
      );
      sides.push(documentId);
    }
    await withBusiness(t.db, business, (scope) =>
      sendGasCard(
        scope,
        { partyId, licenceNumber: '1234567', frontDocumentId: sides[0]!, backDocumentId: sides[1]! },
        media.store,
        NOW,
      ),
    );
    const [card] = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ id: schema.gasCards.id })
        .from(schema.gasCards)
        .where(eq(schema.gasCards.partyId, partyId)),
    );
    await withBusiness(t.db, business, (scope) =>
      decideGasCard(
        scope,
        {
          partyId,
          cardId: card!.id,
          by: BEN,
          decision: {
            decision: 'checked',
            registrationEndsOn: '2027-03-20',
            kinds: { boiler: '2027-03-20' },
            insuranceCoversGas: true,
            listedUnderHandy: true,
          },
        },
        NOW,
      ),
    );
    await fixtures.handymanWrites(NOW);
    await runTeam(t.db, business, { gate: { providers } }, { now: NOW });
    expect(await teamEvents('team.paperwork_asked')).toEqual([{ items: ['gas_safe'] }]);
  }

  const gasCards = () =>
    t.admin<{ licence_number: string; status: string }>(
      `select licence_number, status from gas_cards where business_id = $1 order by sent_at`,
      [business.businessId],
    );
  const benChecks = () =>
    t.admin(
      `select reason from exceptions where business_id = $1 and reason = 'gas_card_check' and resolved_at is null`,
      [business.businessId],
    );

  it('asks for the other side when one comes, then sends both sides to Ben’s register check', async () => {
    await askedForGasCard();
    const before = await gasCards();
    const front = await fixtures.handymanSendsPhotos(1, REPLY);
    const frontReading = {
      paper: 'gas_safe' as const,
      holder: 'Test Handyman',
      side: 'front' as const,
      licence: '7654321',
    };
    expect(await read(front, reads(frontReading))).toBe('gas_side_kept');
    expect(wires().at(-1)).toBe(
      'Thanks Test. Please send a photo of the other side of your Gas Safe card too.',
    );
    expect(await benChecks()).toEqual([]);

    const back = await fixtures.handymanSendsPhotos(1, new Date(REPLY.getTime() + 60_000));
    // The back, then the front again: its licence number was never kept, so it is read once more.
    const describe = reads({ paper: 'gas_safe', side: 'back' }, frontReading);
    expect(await read(back, describe, new Date(REPLY.getTime() + 2 * 60_000))).toBe('gas_sent_for_check');
    expect(describe).toHaveBeenCalledTimes(2);
    expect(await gasCards()).toEqual([...before, { licence_number: '7654321', status: 'sent' }]);
    expect(await benChecks()).toEqual([{ reason: 'gas_card_check' }]);
    expect(wires().at(-1)).toBe(
      'Thanks Test, we have both sides of your Gas Safe card. Ben will check it against the register.',
    );
    // Only Ben's check makes the new card count: his status stays as it was.
    expect((await teamEvents('team.paperwork_status')).map((p) => p.status)).toEqual(['expiring']);
  });
});

describe('the decision record', () => {
  it('names the team skill and a reason for the reading and the insurance it took', async () => {
    await askedForInsurance();
    const turnId = await fixtures.handymanSendsPhotos(1, REPLY);
    await read(turnId, reads({ holder: 'Test Handyman', endsOn: '2028-03-20' }));
    const actions = await withBusiness(t.db, business, (scope) =>
      readClockActions(scope, { from: new Date(NOW.getTime() - DAY), to: new Date(NOW.getTime() + DAY) }),
    );
    expect(
      actions
        .filter((a) => a.type === 'team.paper_read' || a.type === 'team.insurance_taken')
        .map(({ type, skill, reason }) => ({ type, skill, reason })),
    ).toEqual([
      { type: 'team.insurance_taken', skill: 'team', reason: 'insurance_taken' },
      { type: 'team.paper_read', skill: 'team', reason: 'paper_read' },
    ]);
  });
});
