/**
 * The nightly count over real chats (HAO-952 part 2). Each fault the bench's checks hold a scripted
 * chat to is built here as one invented chat, and its count is typed from the chat, not computed by the
 * code under test. People, jobs and words are invented.
 */
import { QUOTE_CALL_LINE, QUOTE_NO_DAY_NOTICE_WORDS, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { CALL_HOLDING_LINE, CALL_UNCONNECTED_LINE } from '@handy-os/desk';
import { quoteFallbackWords } from '@handy-os/quoting';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dayBefore,
  dayWindow,
  deskScoreView,
  readDayChats,
  recordDeskScore,
  scoreChat,
  scoreDay,
  type ScoredChat,
  type ScoredTurn,
} from './desk-score';

const DAY = '2026-11-10';
const { from, until } = dayWindow(DAY);
const AI = 'agent:lead';
const STAFF = partyActor('11111111-1111-4111-8111-111111111111');
const QUOTE = systemActor('quote');
const minutes = (n: number) => from + 9 * 3_600_000 + n * 60_000;
const sent = (approver: string, body: string, at: number): ScoredTurn => ({
  direction: 'outbound',
  channel: 'whatsapp',
  approver,
  body,
  at,
});
const heard = (body: string, at: number): ScoredTurn => ({
  direction: 'inbound',
  channel: 'whatsapp',
  approver: null,
  body,
  at,
});
const chat = (turns: ScoredTurn[], more: Partial<ScoredChat> = {}): ScoredChat => ({
  turns,
  releasedAt: [],
  connectedCallAt: [],
  spam: false,
  ...more,
});
const score = (c: ScoredChat, approved: string[] = []) => scoreChat(c, { from, until }, approved).counts;

describe('scoreChat: one invented chat per fault', () => {
  it('counts a quote message that went just before the desk answered', () => {
    const counts = score(
      chat([
        heard('The cabinet door needs rehanging, here is my postcode', minutes(0)),
        sent(QUOTE, 'Here is your quote: https://example.invalid/q/abc', minutes(1)),
        sent(AI, 'Thanks, yes we bring the hinges.', minutes(1.1)),
      ]),
    );
    expect(counts.quote_messages).toBe(1);
    expect(counts.quote_before_reply).toBe(1);
    expect(counts.replies_sent).toBe(1);
  });

  it('does not count a reply that went before the quote', () => {
    const counts = score(
      chat([
        heard('Can you hang a shelf?', minutes(0)),
        sent(AI, 'Yes, we can.', minutes(1)),
        sent(QUOTE, 'Here is your quote: https://example.invalid/q/abc', minutes(1.1)),
      ]),
    );
    expect(counts.quote_before_reply).toBe(0);
  });

  it('counts a second quote message in a chat as sent again, and one in the fixed backup words', () => {
    const backup = quoteFallbackWords({
      firstName: 'Maya',
      link: 'https://example.invalid/q/abc',
      callLine: QUOTE_CALL_LINE,
      spoke: false,
      greeted: true,
    });
    const counts = score(
      chat([
        sent(QUOTE, backup, minutes(0) - 86_400_000),
        sent(QUOTE, 'Your quote has changed: https://example.invalid/q/abc', minutes(5)),
        sent(QUOTE, backup, minutes(10)),
      ]),
    );
    expect(counts.quote_messages).toBe(2);
    expect(counts.quote_resent).toBe(2);
    expect(counts.quote_backup_words).toBe(1);
  });

  it('counts the same day notice sent twice', () => {
    const notice = `Hello. ${QUOTE_NO_DAY_NOTICE_WORDS}`;
    const counts = score(chat([sent(QUOTE, notice, minutes(0)), sent(QUOTE, notice, minutes(30))]));
    expect(counts.notices_sent).toBe(2);
    expect(counts.notices_repeated).toBe(1);
  });

  it('counts an approved line and the no-detail line sent a second time in a chat', () => {
    const approved = 'We bring the paint and the brushes with us on every painting job.';
    const counts = score(
      chat([
        sent(AI, approved, minutes(0)),
        sent(AI, `Yes. ${approved}`, minutes(20)),
        sent(AI, "We don't have that detail to hand, I will ask Ben.", minutes(30)),
        sent(AI, "We don't have that detail to hand either.", minutes(40)),
      ]),
      [approved],
    );
    expect(counts.replies_sent).toBe(4);
    expect(counts.same_line_twice).toBe(2);
  });

  it('counts an AI reply and a quote follow-up after staff wrote, until staff give the chat back', () => {
    const counts = score(
      chat(
        [
          sent(STAFF, 'The price stands, I can offer two visits.', minutes(0)),
          heard('Which days?', minutes(1)),
          sent(AI, 'Tuesday or Thursday.', minutes(2)),
          sent(systemActor('quote_followup'), 'Just checking in on your quote.', minutes(120)),
          sent(AI, 'Back with the AI.', minutes(200)),
        ],
        { releasedAt: [minutes(150)] },
      ),
    );
    expect(counts.ai_after_staff).toBe(1);
    expect(counts.follow_up_after_staff).toBe(1);
  });

  it('does not count an AI reply once staff have given the chat back, or a day after they wrote', () => {
    const released = score(
      chat([sent(STAFF, 'I will handle this one.', minutes(0)), sent(AI, 'Back with the AI.', minutes(30))], {
        releasedAt: [minutes(20)],
      }),
    );
    expect(released.ai_after_staff).toBe(0);
    const old = score(
      chat([
        sent(STAFF, 'Done last week.', minutes(0) - 3 * 86_400_000),
        sent(AI, 'A new enquiry.', minutes(0)),
      ]),
    );
    expect(old.ai_after_staff).toBe(0);
  });

  it('counts a holding line with no connected call and no missed-call line, and not one that connected', () => {
    const lost = score(chat([sent(AI, CALL_HOLDING_LINE, minutes(0))]));
    expect(lost.holding_lines).toBe(1);
    expect(lost.holding_without_call).toBe(1);
    const plain = score(
      chat([sent(AI, CALL_HOLDING_LINE, minutes(0)), sent(AI, CALL_UNCONNECTED_LINE, minutes(1))]),
    );
    expect(plain.holding_without_call).toBe(0);
    const connected = score(
      chat([sent(AI, CALL_HOLDING_LINE, minutes(0))], { connectedCallAt: [minutes(3)] }),
    );
    expect(connected.holding_without_call).toBe(0);
  });

  it('counts a customer who waited over 30 minutes, and leaves a spam sender and a phone call out', () => {
    const waited = scoreChat(
      chat([
        heard('Hello?', minutes(0)),
        sent(AI, 'Sorry for the wait.', minutes(45)),
        heard('Thanks', minutes(50)),
      ]),
      { from, until },
      [],
    );
    expect(waited.counts.customer_messages).toBe(2);
    // The second message is still unanswered when the day ends, so it has waited all the rest of it.
    expect(waited.counts.waits_over_30_minutes).toBe(2);
    expect(waited.waits[0]).toBe(45 * 60_000);
    const spam = score(chat([heard('Cheap leads for your business', minutes(0))], { spam: true }));
    expect(spam.customer_messages).toBe(0);
    const call = score(chat([{ ...heard('', minutes(0)), channel: 'call' }]));
    expect(call.customer_messages).toBe(0);
  });
});

describe('scoreDay', () => {
  it('adds chats together, takes the median wait in seconds and carries the day-level counts', () => {
    const a = chat([heard('Hi', minutes(0)), sent(AI, 'Hello', minutes(1))]);
    const b = chat([heard('Hi', minutes(0)), sent(AI, 'Hello', minutes(3))]);
    const c = chat([heard('Hi', minutes(0)), sent(AI, 'Hello', minutes(5))]);
    const counts = scoreDay([a, b, c], { from, until }, [], { sendsRefused: 4, handedOverByRefusal: 1 });
    expect(counts.chats).toBe(3);
    expect(counts.replies_sent).toBe(3);
    expect(counts.median_reply_seconds).toBe(180);
    expect(counts.sends_refused).toBe(4);
    expect(counts.handed_over_by_refusal).toBe(1);
  });
});

describe('the day counted', () => {
  it('is the UTC day before the run', () => {
    expect(dayBefore(new Date('2026-11-11T02:00:00Z'))).toBe('2026-11-10');
    expect(until - from).toBe(86_400_000);
  });
});

describe('recordDeskScore on a database', () => {
  let t: TestDatabase;
  let first: Awaited<ReturnType<typeof seedTestBusinesses>>['first'];
  beforeAll(async () => {
    t = await createTestDatabase();
    first = (await seedTestBusinesses(t.db)).first;
    await withBusiness(t.db, first, async (scope) => {
      const row = async (
        direction: 'inbound' | 'outbound',
        approver: string | null,
        body: string,
        at: number,
      ) => {
        const [made] = await scope.tx
          .insert(schema.turns)
          .values({
            businessId: scope.businessId,
            conversationId: first.conversationId,
            direction,
            channel: 'whatsapp',
            partyIdentifierId: first.customerPhoneIdentifierId,
            status: direction === 'outbound' ? 'sent' : 'received',
            body,
            approver,
            retentionClass: 'conversation',
            jobId: first.jobId,
            occurredAt: new Date(at),
          })
          .returning({ id: schema.turns.id });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: systemActor('desk_score_test'),
          subjectId: made!.id,
          payload: {
            conversationId: first.conversationId,
            direction,
            channel: 'whatsapp',
            jobId: first.jobId,
          },
          jobId: first.jobId,
          channel: 'whatsapp',
          idempotencyKey: `desk_score_test:${made!.id}`,
        });
      };
      await row('inbound', null, 'Can you rehang a door?', minutes(0));
      await row('outbound', QUOTE, 'Here is your quote: https://example.invalid/q/abc', minutes(1));
      await row('outbound', AI, 'Yes, we bring the hinges.', minutes(1.1));
    });
  });
  afterAll(async () => {
    await t.close();
  });

  it('keeps one row of numbers for the day, once, with no words in it', async () => {
    const now = new Date('2026-11-11T02:00:00Z');
    expect(await withBusiness(t.db, first, (scope) => recordDeskScore(scope, DAY, now))).toBe(true);
    expect(await withBusiness(t.db, first, (scope) => recordDeskScore(scope, DAY, now))).toBe(false);
    const view = await withBusiness(t.db, first, (scope) => deskScoreView(scope));
    // The seeded business already holds one night, 6 October; the newest night comes first.
    expect(view.days.map((d) => d.day)).toEqual([DAY, '2026-10-06']);
    const counts = view.days[0]!.counts;
    expect(counts.chats).toBe(1);
    expect(counts.quote_messages).toBe(1);
    expect(counts.quote_before_reply).toBe(1);
    expect(counts.replies_sent).toBe(1);
    const [stored] = await t.admin(`select counts from desk_score_days where business_id=$1`, [
      first.businessId,
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/hinges|quote:|example/);
  });
  it("reads a failed send's rollback as no handback, and a real Release as one", async () => {
    await withBusiness(t.db, first, async (scope) => {
      const release = (key: string, at: number) =>
        appendEvent(scope, {
          type: 'human.released_thread',
          actor: STAFF,
          subjectId: first.conversationId,
          payload: {},
          idempotencyKey: key,
          occurredAt: new Date(at),
        });
      await release(`human.released_thread:undo:desk_score_test_failed_send`, minutes(5));
      await release(`human.released_thread:desk_score_test_release`, minutes(10));
    });
    const read = await withBusiness(t.db, first, (scope) => readDayChats(scope, DAY, new Date(until)));
    expect(read.chats[0]!.releasedAt).toEqual([minutes(10)]);
  });
});
