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
import { receiveMessage } from '@handy-os/comms';
import { withBusiness, type Database } from '@handy-os/db';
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
import type { seedDashboardFixtures } from '@handy-os/api/testing';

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
