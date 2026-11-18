/**
 * A believable Wednesday morning on Ben's desk, for looking at the desk in the preview
 * (`morning-server.ts`). Everyone here is invented: names made up, phone numbers in Ofcom's drama
 * range, no real address. Every row is written by the command that writes it in the product.
 *
 * What it adds on top of the dashboard fixtures (fence and window nobody can take, offers and quotes
 * in flight):
 *
 *   two customers waiting on a reply, one about a job already done, one a fresh enquiry
 *   a complaint about the worktop, with an older unsent message on the same job (they fold together)
 *   a quote link that could not be sent
 *   a call to write up and a call whose fit is uncertain
 *   Craig, who fits a job but has opened no working days, so its offer is held for him
 *   the team's week: one full week, one with two days off, Craig with none
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { linkConversationJob, receiveMessage, type Providers } from '@handy-os/comms';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { deliverApprovedQuote } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import type { SeededBusiness } from '@handy-os/db/testing';
import {
  raiseCallToReconcile,
  raiseComplaint,
  raiseCustomerWaiting,
  raiseException,
  raiseMessageUnsent,
  raiseUnassigned,
} from '@handy-os/desk';
import { setTypedDay } from '@handy-os/scheduling';
import { seedQuoteFixture, type seedDashboardFixtures } from '@handy-os/api/testing';

type DashboardFixtures = Awaited<ReturnType<typeof seedDashboardFixtures>>;

const BY = systemActor('morning-fixtures');
const MINUTE = 60_000;
const WEEK = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'] as const;

export async function seedMorning(
  db: Database,
  business: SeededBusiness,
  dashboard: DashboardFixtures,
  craig: string,
  now: Date,
) {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);

  // Two customers whose messages have had no reply.
  const waiting = [
    {
      name: 'Hannah Brook',
      phone: '+447700900311',
      body: 'Morning. The shower is still dripping after Monday’s visit. Can someone come back this week?',
      minutes: 26,
    },
    {
      name: 'Tom Ellery',
      phone: '+447700900312',
      body: 'Hi, could I get a price for putting a 55 inch TV up on a plasterboard wall? Cables hidden if possible.',
      minutes: 9,
    },
  ];
  for (const person of waiting) {
    const at = ago(person.minutes);
    const turn = await receiveMessage(
      db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${person.phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: person.body,
        profileName: person.name,
        providerMessageId: randomUUID(),
      },
      { now: () => at },
    );
    if (turn.outcome !== 'recorded') throw new Error(`morning fixture: ${turn.outcome}`);
    await withBusiness(db, business, (scope) =>
      raiseCustomerWaiting(scope, {
        jobId: null,
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        lastReason: 'no_reply_drafted',
        by: BY,
        at: new Date(at.getTime() + 2 * MINUTE),
      }),
    );
  }

  await withBusiness(db, business, async (scope) => {
    // The worktop: an unsent message last night, and this morning a complaint. One stack.
    await raiseMessageUnsent(scope, {
      jobId: dashboard.jobs.worktop,
      key: `morning:worktop-reminder`,
      refusal: 'outside_window',
      by: BY,
      at: ago(15 * 60),
    });
    await raiseComplaint(scope, {
      jobId: dashboard.jobs.worktop,
      subjectId: `morning:worktop-complaint`,
      by: BY,
      at: ago(40),
    });
    // The grout quote's link did not go.
    await raiseMessageUnsent(scope, {
      jobId: dashboard.jobs.grout,
      key: `morning:grout-quote-link`,
      refusal: 'quote_link_not_delivered',
      by: BY,
      at: ago(55),
    });
    // Calls: one to write up, one whose fit the call could not settle.
    await raiseCallToReconcile(scope, {
      jobId: dashboard.jobs.shelves,
      callId: randomUUID(),
      by: BY,
      at: ago(70),
    });
    await raiseException(scope, {
      jobId: dashboard.jobs.gutter,
      kind: 'held',
      reason: 'call_fit_uncertain',
      context: {},
      key: `held:morning:gutter-call`,
      by: BY,
      at: ago(35),
    });
    // Craig fits the dripping tap but has opened no days: its offer waits on him.
    await raiseUnassigned(scope, {
      jobId: business.jobId,
      reason: 'awaiting_handyman_days',
      by: BY,
      at: ago(80),
    });

    // The week: one handyman full, one with Wednesday and Friday off, Craig with nothing open.
    const days: Array<[string, readonly boolean[]]> = [
      [business.parties.contractor, [true, true, true, true, true]],
      [dashboard.otherHandyman, [true, true, false, true, false]],
      [craig, [false, false, false, false, false]],
    ];
    for (const [partyId, open] of days)
      for (const [index, day] of WEEK.entries())
        await setTypedDay(
          scope,
          open[index]
            ? { partyId, day, isAvailable: true, startTime: '08:00', endTime: '17:00', by: BY }
            : { partyId, day, isAvailable: false, by: BY },
          ago(24 * 60 - index),
        );
  });
}

/**
 * Customers in play this morning, for the live list: a fresh enquiry, a quote drafted and waiting on
 * its handyman, one sent, and one the customer has sent and replied to. Each is a real conversation
 * tied to its job, and a sent link goes through the quote's own delivery with fake providers. Returns
 * the tokens of quotes to open as the customer, so they show as opened.
 */
export async function seedLiveMorning(
  db: Database,
  business: SeededBusiness,
  handymen: readonly string[],
  providers: Providers,
  now: Date,
  origin: string,
): Promise<string[]> {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);
  const people = [
    {
      name: 'Priya Shah',
      phone: '+447700900321',
      body: 'Hello, I need three floating shelves put up in the bedroom, plasterboard walls.',
      minutes: 50,
      quote: { title: 'Put up three bedroom shelves', approve: false, send: false, reply: null },
    },
    {
      name: 'Marcus Green',
      phone: '+447700900322',
      body: 'Can someone move a double bed upstairs and fit the headboard to the wall?',
      minutes: 190,
      quote: {
        title: 'Move a bed upstairs and fit the headboard',
        approve: true,
        send: true,
        reply: 'Thanks, looks good. Is Friday morning possible?',
      },
    },
    {
      name: 'Sophie Turner',
      phone: '+447700900323',
      body: 'The kitchen worktop needs replacing, about three metres, laminate.',
      minutes: 300,
      quote: { title: 'Replace a three metre kitchen worktop', approve: true, send: true, reply: null },
    },
    {
      name: 'Daniel Brooks',
      phone: '+447700900324',
      body: 'Hi, do you do bathroom silicone? The seal round the bath has gone black.',
      minutes: 3,
      quote: null,
    },
  ];
  const tokens: string[] = [];
  for (const [index, person] of people.entries()) {
    const turn = await receiveMessage(
      db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${person.phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: person.body,
        profileName: person.name,
        providerMessageId: randomUUID(),
      },
      { now: () => ago(person.minutes) },
    );
    if (turn.outcome !== 'recorded') throw new Error(`morning fixture: ${turn.outcome}`);
    if (!person.quote) continue;
    const [conversation] = await withBusiness(db, business, (scope) =>
      scope.tx
        .select({ partyId: schema.conversations.partyId })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.businessId, scope.businessId),
            eq(schema.conversations.id, turn.conversationId),
          ),
        ),
    );
    if (!conversation) throw new Error('morning fixture: no conversation');
    const quote = await seedQuoteFixture(db, business, {
      handyman: handymen[index % handymen.length]!,
      customer: conversation.partyId,
      title: person.quote.title,
      approve: person.quote.approve,
    });
    await withBusiness(db, business, (scope) =>
      linkConversationJob(scope, { conversationId: turn.conversationId, jobId: quote.jobId, by: BY }),
    );
    if (person.quote.send) {
      await deliverApprovedQuote(db, business, {
        providers,
        publicSiteOrigin: origin,
        now: ago(person.minutes - 20),
        quoteId: quote.quoteId,
        versionId: quote.versionId,
        jobId: quote.jobId,
      });
      tokens.push(quote.token);
    }
    if (person.quote.reply) {
      const reply = await receiveMessage(
        db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${person.phone}`,
          to: `whatsapp:${business.businessPhone}`,
          body: person.quote.reply,
          profileName: person.name,
          providerMessageId: randomUUID(),
        },
        { now: () => ago(12) },
      );
      if (reply.outcome !== 'recorded') throw new Error(`morning fixture: ${reply.outcome}`);
    }
  }
  return tokens;
}
