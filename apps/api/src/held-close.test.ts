/**
 * Closing a held card is silent; answering it is a separate action (ruling 38, "release or answer").
 * On 17 Nov 2026 Ben closed three cards held because no handyman could be offered the job, and the
 * lead agent messaged each customer at once: a close released the held turn and ran it again. Here the
 * production call (`resolveDeskException`, `cleared`, with a note) queues nothing for the customer,
 * and only the explicit reply does. Closing a Gas Safe card's queue card instead of checking it refuses
 * the card (the captain's choice for the gas plan). Invented people only.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerInputSequence, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { memoryObjectStore } from '@handy-os/money';
import { handymanGasCard, prepareGasCardPhoto, sendGasCard } from '@handy-os/orchestration';
import {
  createCaseFile,
  holdItem,
  listOpenExceptions,
  loadCaseFile,
  missingFor,
  openException,
  saveCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { DeskActionError, resolveDeskException } from './actions/exceptions';
import { approveOrEditQuote, loadQuoteVersion } from '@handy-os/quoting';
import { seedQuoteFixture } from './quote-fixtures';

let t: TestDatabase;
// One set for the file: a fake's delivery numbers restart with each set and the turns table keeps them unique.
const providers = createFakeProviders();
let business: SeededBusiness;
const BY = systemActor('test');
const AT = new Date('2026-11-17T06:53:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const principal = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});

/** A lead turn held because nobody could be offered the job, and its card on Ben's queue. */
async function uncoveredDraft() {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'Can someone hang a pendant light shade?' },
    { newId: () => randomUUID() },
  );
  return withBusiness(t.db, business, async (scope) => {
    const stored = await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: null,
      by: BY,
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can someone hang a pendant light shade?',
      reason:
        'the ready draft is uncovered: nobody is eligible to be offered this job; come back to the customer',
      missing: missingFor('lead_turn_failed'),
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: BY });
    const card = (await listOpenExceptions(scope)).find(
      (row) => row.kind === 'held' && row.context.recovery?.itemId === held.value.id,
    );
    if (!card || card.kind !== 'held') throw new Error('the held turn did not reach the queue');
    expect(card.reason).toBe('communication_unresolved_hold');
    return { fileId: file.id, key: card.key, itemId: held.value.id };
  });
}

const releasedJobs = (itemId: string) =>
  t.admin<{ payload: unknown }>(
    "select payload from queue.jobs where business_id=$1 and type='case.released' and dedupe_key=$2",
    [business.businessId, `case.released:${itemId}`],
  );

it('refuses a Gas Safe card whose queue card Ben closes without checking', async () => {
  const partyId = business.parties.contractor;
  const store = memoryObjectStore();
  const side = async (words: string) => {
    const bytes = new TextEncoder().encode(words);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const { documentId } = await withBusiness(t.db, business, (scope) =>
      prepareGasCardPhoto(
        scope,
        { partyId, contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by: BY },
        store,
      ),
    );
    await store.put(`${business.businessId}/party/${partyId}/gas_safe_card/${sha256}`, bytes, 'image/jpeg');
    return documentId;
  };
  const frontDocumentId = await side('invented front');
  const backDocumentId = await side('invented back');
  await withBusiness(t.db, business, (scope) =>
    sendGasCard(scope, { partyId, licenceNumber: '1000009', frontDocumentId, backDocumentId }, store, AT),
  );
  const card = (await withBusiness(t.db, business, listOpenExceptions)).find(
    (row) =>
      row.kind === 'held' && row.reason === 'gas_card_check' && row.context.handymanPartyId === partyId,
  )!;

  await resolveDeskException(t.db, principal(), card.key, 'cleared', AT, 'Not a card');

  const view = await withBusiness(t.db, business, (scope) => handymanGasCard(scope, partyId, AT));
  expect(view.sent?.status).toBe('refused');
});

it('closes the card as handled with nothing queued for the customer', async () => {
  const { fileId, key, itemId } = await uncoveredDraft();
  expect(await resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Rang her myself')).toEqual({
    id: key,
    outcome: 'resolved',
  });
  expect(await releasedJobs(itemId)).toEqual([]);
  expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).toBeNull();
  const read = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
  expect(read!.file.held.some((item) => item.id === itemId)).toBe(false);
});

it('sends the note on as the answer only when Ben asks for the reply', async () => {
  const { fileId, key, itemId } = await uncoveredDraft();
  await resolveDeskException(
    t.db,
    principal(),
    key,
    'cleared',
    AT,
    'We will have a handyman for you by Thursday',
    null,
    null,
    undefined,
    null,
    undefined,
    undefined,
    true,
  );
  expect(await releasedJobs(itemId)).toEqual([{ payload: { caseFileId: fileId, itemId } }]);
});

it('refuses a reply on a decline, which closes with nothing sent', async () => {
  const { key } = await uncoveredDraft();
  await expect(
    resolveDeskException(
      t.db,
      principal(),
      key,
      'declined',
      AT,
      'Not for us',
      null,
      null,
      undefined,
      null,
      undefined,
      undefined,
      true,
    ),
  ).rejects.toBeInstanceOf(DeskActionError);
});

/** A tree enquiry held for Ben's hand price on the job given, its card on his queue. */
async function treeHold(jobId: string | null) {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'Tree work: please take down the sycamore at the back' },
    { newId: () => randomUUID() },
  );
  const reason = 'tree_work_priced_by_hand: the enquiry is marked as tree work; Ben prices it by hand';
  return withBusiness(t.db, business, async (scope) => {
    const created = await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId,
      by: BY,
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Tree work: please take down the sycamore at the back',
      reason,
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, created, { by: BY });
    return {
      fileId: created.file.id,
      itemId: held.value.id,
      key: `held:tree_work_priced_by_hand:${held.value.id}`,
    };
  });
}

/** The send the quote writer queues for a price Ben sends (`sendHandyPrice`). */
const queueSend = (jobId: string, versionId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const version = (await loadQuoteVersion(scope, versionId))!;
    await enqueueJob(
      scope,
      {
        type: 'quote.send_link',
        payload: { jobId, quoteId: version.quoteId, versionId },
        dedupeKey: `quote.send_link:${versionId}`,
      },
      AT,
    );
  });

const isHeld = async (fileId: string, itemId: string) =>
  (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId)))!.file.held.some(
    (item) => item.id === itemId,
  );

it('keeps a tree job on Ben’s queue when he closes it before any price has gone out', async () => {
  const { fileId, itemId, key } = await treeHold(null);

  await expect(resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it')).rejects.toThrow();

  expect(await isHeld(fileId, itemId)).toBe(true);
  expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).not.toBeNull();
});

/** Intent: Ben's close ends the tree hold only once the customer has the price (a send the gate accepted). */
it('keeps a tree job held while its approved price is unsent, and releases it once the link has gone', async () => {
  const quoted = await seedQuoteFixture(t.db, business, { handyman: business.parties.contractor });
  const { fileId, itemId, key } = await treeHold(quoted.jobId);
  expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).not.toBeNull();

  await expect(resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it')).rejects.toThrow();
  expect(await isHeld(fileId, itemId)).toBe(true);

  const sendLink = async (versionId: string) => {
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, business.parties.customer),
        ),
        sender: 'system.quote',
        approver: systemActor('quote'),
        toPartyId: business.parties.customer,
        channel: 'whatsapp',
        body: 'Your quote: https://quotes.example.invalid/q/test-token',
        idempotencyKey: `quote.link:${versionId}`,
        jobId: quoted.jobId,
      },
      { providers, now: () => AT },
    );
    expect(sent.outcome).toBe('sent');
  };
  await sendLink(quoted.versionId);

  // Ben reprices: the first price went, but the one that stands now has not.
  const lines = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId)))!
    .lines;
  const replacement = await approveOrEditQuote(t.db, business, {
    versionId: quoted.versionId,
    byPartyId: business.parties.operator,
    edit: { lines: [{ lineKey: lines[0]!.lineKey, minutes: lines[0]!.minutes + 30 }] },
  });
  expect(replacement.versionId).not.toBe(quoted.versionId);
  await queueSend(quoted.jobId, replacement.versionId);
  await expect(resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it')).rejects.toThrow();
  expect(await isHeld(fileId, itemId)).toBe(true);

  await sendLink(replacement.versionId);

  await resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it');

  expect(await isHeld(fileId, itemId)).toBe(false);
  const read = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
  await withBusiness(t.db, business, (scope) => saveCaseFile(scope, read!, { by: BY }));
  expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).toBeNull();
});

/** Intent: K9, "Save without resending" puts the new price under the link the customer holds, which is a price out. */
it('releases a tree hold whose new price was saved under a delivered link, with no send of its own', async () => {
  const quoted = await seedQuoteFixture(t.db, business, { handyman: business.parties.contractor });
  const { fileId, itemId, key } = await treeHold(quoted.jobId);
  await sendMessage(
    t.db,
    business,
    {
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, business.parties.customer),
      ),
      sender: 'system.quote',
      approver: systemActor('quote'),
      toPartyId: business.parties.customer,
      channel: 'whatsapp',
      body: 'Your quote: https://quotes.example.invalid/q/test-token',
      idempotencyKey: `quote.link:${quoted.versionId}`,
      jobId: quoted.jobId,
    },
    { providers, now: () => AT },
  );
  const lines = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId)))!
    .lines;
  const replacement = await approveOrEditQuote(t.db, business, {
    versionId: quoted.versionId,
    byPartyId: business.parties.operator,
    edit: { lines: [{ lineKey: lines[0]!.lineKey, minutes: lines[0]!.minutes + 30 }] },
  });
  await queueSend(quoted.jobId, replacement.versionId);
  // Its own send is queued: not yet out.
  await expect(resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it')).rejects.toThrow();
  expect(await isHeld(fileId, itemId)).toBe(true);

  // The save path queues none (apps/api quote-edit-unopened.test.ts asserts it).
  await t.admin(`delete from queue.jobs where business_id = $1 and dedupe_key like $2`, [
    business.businessId,
    `quote.send_link:${replacement.versionId}%`,
  ]);
  await resolveDeskException(t.db, principal(), key, 'cleared', AT, 'Priced it');

  expect(await isHeld(fileId, itemId)).toBe(false);
});
