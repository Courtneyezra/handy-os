import { customerInputSequence } from './inbound-currentness';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVED_TEMPLATES, APPROVED_TEMPLATE_SETTING, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { carriesCustomerWords } from './approved-templates';
import { sendMessage } from './gate';
import { createFakeProviders } from './providers/fakes';

let t: TestDatabase;
let seeded: SeededBusinesses;
const providers = createFakeProviders();
let now: Date;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // Seeded turns use the database clock; place every send beyond their session window.
  const [latest] = await t.admin<{ at: string }>('select max(occurred_at) as at from turns');
  now = new Date(new Date(latest!.at).getTime() + 25 * 60 * 60_000);
});
afterAll(() => t.close());

const send = async (
  variables: Record<string, string>,
  business = seeded.first,
  id = 'post_call_followup_v1',
) =>
  sendMessage(
    t.db,
    business,
    {
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, business.parties.customer),
      ),
      sender: 'system.quote',
      approver: systemActor('quote'),
      toPartyId: business.parties.customer,
      body: 'This unapproved body must never be sent as the template.',
      template: { id, variables },
      idempotencyKey: randomUUID(),
    },
    { providers, now: () => now },
  );

describe('approved templates at the outbound gate', () => {
  it.each([
    [{ '1': 'Alex', '2': 'the tap' }, 'Alex', 'the tap'],
    [{ '1': '', '2': 'the tap' }, 'there', 'the tap'],
    [{ '1': 'Alex', '2': '' }, 'Alex', 'your job'],
    [{ '1': 'undefined', '2': 'null' }, 'there', 'your job'],
  ] as const)(
    'renders grammatical verified copy for %j outside the session window',
    async (variables, name, job) => {
      expect(await send(variables)).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
      expect(providers.messaging.sent.at(-1)).toMatchObject({
        template: { id: 'HX46de2b9c0399f5bd227b0c3b9cd1f7bf', variables: { '1': name, '2': job } },
        body: `Hi ${name}, good to speak just now about ${job}. Whenever you get a chance, send over the photos we talked about and we will get your price to you. Just reply to this message.`,
      });
    },
  );

  it.each([
    ["It's wired in. It will need connecting", 'your job'],
    ['Hi, my kitchen tap is dripping. Can you take a look?', 'your job'],
    ['Hi, my kitchen tap is dripping, can you take a look', 'your job'],
    ['your light shade', 'your light shade'],
  ])("never fills a job slot with the customer's own words: %j reads as %j", async (topic, job) => {
    // The seeded customer's message is "Hi, my kitchen tap is dripping. Can you take a look?".
    expect(await send({ '1': 'Alex', '2': topic }, seeded.first, 'answer_ready_reopen_v1')).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
    const wire = providers.messaging.sent.at(-1);
    expect(wire).toMatchObject({ template: { variables: { '1': 'Alex', '2': job } } });
    expect(wire?.body).toBe(
      `Hi Alex, you asked us about ${job} and we have an answer for you. Reply to this message and we will send it straight over.`,
    );
  });

  it("reads a job slot that is one of the customer's messages word for word as theirs", () => {
    const said = new Set(['can you fix my tap']);
    expect(carriesCustomerWords('Can you fix my tap', said)).toBe(true);
    expect(carriesCustomerWords('your tap', said)).toBe(false);
    expect(carriesCustomerWords('light shade', new Set(['light shade']))).toBe(false);
  });

  it("keeps the customer's words in a slot whose approved copy quotes them", async () => {
    const said = 'Hi, my kitchen tap is dripping. Can you take a look?';
    await send({ '1': 'Alex', '2': said }, seeded.first, 'web_enquiry_ack_context');
    expect(providers.messaging.sent.at(-1)).toMatchObject({ template: { variables: { '2': said } } });
  });

  // Seen live on 3 December 2026: a web form's acknowledgement never went, as its value had a line break.
  it('sends a message typed over several lines as one line, as WhatsApp takes no other', async () => {
    const said = 'My kitchen tap is dripping.\n\n\tIt is a mixer tap.\r\nCan you take      a look?';
    expect(await send({ '1': 'Alex', '2': said }, seeded.first, 'web_enquiry_ack_context')).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      template: { variables: { '2': 'My kitchen tap is dripping. It is a mixer tap. Can you take a look?' } },
    });
  });

  it('reads the ContentSid override for exactly one business', async () => {
    const sid = 'HX00000000000000000000000000000001';
    await withBusiness(t.db, seeded.first, async (scope) => {
      await writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { post_call_followup_v1: sid },
        by: systemActor('test'),
      });
    });
    await send({});
    expect(providers.messaging.sent.filter((wire) => wire.channel === 'whatsapp').at(-1)?.template?.id).toBe(
      sid,
    );
    await send({}, seeded.second);
    expect(providers.messaging.sent.filter((wire) => wire.channel === 'whatsapp').at(-1)?.template?.id).toBe(
      'HX46de2b9c0399f5bd227b0c3b9cd1f7bf',
    );
  });

  it('never treats an unapproved symbolic purpose as permission to send outside the window', async () => {
    const before = providers.messaging.sent.length;
    expect(await send({}, seeded.first, 'handy_handyman_notice')).toMatchObject({
      outcome: 'refused',
      reason: 'window_shut',
    });
    expect(providers.messaging.sent).toHaveLength(before);
  });

  it.each(Object.values(APPROVED_TEMPLATES).map((template) => template.id))(
    'refuses registry ContentSid %s as a purpose alias',
    async (id) => {
      const before = providers.messaging.sent.length;
      expect(await send({}, seeded.first, id)).toMatchObject({
        outcome: 'refused',
        reason: 'window_shut',
      });
      expect(providers.messaging.sent).toHaveLength(before);
    },
  );

  it.each(['invoice.whatsapp_template', 'invoice.reminder_whatsapp_template'])(
    'retains the configured ContentSid path for %s',
    async (key) => {
      const id = randomUUID();
      const sid = `HX${id.replaceAll('-', '')}`;
      await withBusiness(t.db, seeded.first, async (scope) => {
        await writeSetting(scope, { key, value: { id: sid }, by: systemActor('test') });
      });
      expect(await send({ '1': 'Invoice reference' }, seeded.first, sid)).toMatchObject({
        outcome: 'sent',
        channel: 'whatsapp',
      });
      const wire = providers.messaging.sent.at(-1);
      if (wire?.channel !== 'whatsapp') throw new Error('Expected a WhatsApp message');
      expect(wire.template).toEqual({
        id: sid,
        variables: { '1': 'Invoice reference' },
      });
    },
  );

  it('refuses a template link variable when it has no value', async () => {
    const before = providers.messaging.sent.length;
    await expect(send({ '1': '' }, seeded.first, 'quote_ready_link')).rejects.toThrow('needs link');
    expect(providers.messaging.sent).toHaveLength(before);
  });

  it("never stands in for a handyman's name: an approved template refuses it missing", async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      await writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { handyman_assigned_v1: { id: `HX${'5'.repeat(32)}`, approved: true } },
        by: systemActor('test'),
      });
    });
    const before = providers.messaging.sent.length;
    for (const missing of [{}, { '1': '' }, { '1': 'undefined' }] as Record<string, string>[])
      await expect(send(missing, seeded.second, 'handyman_assigned_v1')).rejects.toThrow('needs handyman');
    expect(providers.messaging.sent).toHaveLength(before);
    expect(await send({ '1': 'Dave' }, seeded.second, 'handyman_assigned_v1')).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      template: { id: `HX${'5'.repeat(32)}`, variables: { '1': 'Dave' } },
      body: "Good news, Dave's taking your job and will be in touch shortly.",
    });
  });
});
