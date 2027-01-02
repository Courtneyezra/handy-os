/**
 * The offer to refuse quote reminders on the desk as the production worker runs it (HAO-2015): the
 * worker's own production flags (`PRODUCTION_DESK_FLAGS`: the case router, the lead agent and the
 * offer) over the one gate, with scripted models and in-memory providers. On WhatsApp, by text and by
 * email the offer goes on the lead agent's first reply to each address, and on WhatsApp under the
 * router's greeting, and on no reply after it, one to photos included; the desk's own record keeps it
 * as said.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, createMediaDescriber } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveEmail, receiveMessage, type InboundMedia } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { REMINDER_OPT_OUT_LINE } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { DEFAULT_FIXED_LINES, EMAIL_SIGN_OFF, openCaseFileOf } from '@handy-os/desk';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { memoryObjectStore } from '@handy-os/money';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
let serial = 800;

const image = {
  bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
  contentType: 'image/jpeg',
};

const WORDS = "Thanks, we can help with that. What's the postcode for the job?";

const reading = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
  ...over,
});

/**
 * A bare "Hi" reads as unclear, as the live bench read it (case-routing.test.ts); anything else is an
 * enquiry. The lead agent answers each with the same words.
 */
const models = () =>
  new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? /\nHi\s*$/.test(call.user)
          ? reading({ intent: 'unclear', confidence: 0.3 })
          : reading()
        : routerReading({ communication: { kind: 'none', confidence: 1 } }),
    specialist: () => ({}),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Asked for the postcode.', outcome: 'replied', declined: false } }
        : { tools: [{ name: 'send_message', input: { text: WORDS, template: null } }] },
  });

/** One pass of the worker over what has arrived, a little after it arrived; no turn of it fails. */
async function work() {
  clock += 10_000;
  const result = await workDeskQueue(t.db, business, worker(models()));
  expect(result.turns.filter((turn) => turn.outcome.outcome === 'failed')).toEqual([]);
}

/** The worker with the production desk's flags, as `production.ts` gives it them. */
function worker(client: FakeModelClient): DeskWorkerDeps {
  const store = memoryObjectStore({ durability: 'stored' });
  // No model key: a photo is held for a person and the customer gets the receipt for it.
  const describe = createMediaDescriber({ env: {}, read: (path) => store.get(path), onFailure: () => {} });
  return {
    providers,
    now,
    quietMs: 0,
    ...PRODUCTION_DESK_FLAGS,
    media: { store, provider: { read: async () => image } },
    desk: { client, scoping: { describe } },
  };
}

type Channel = 'whatsapp' | 'sms' | 'email';

/** Someone who writes to us on one channel from one address, and what we sent back there. */
function customer(channel: Channel) {
  const n = serial++;
  const address = channel === 'email' ? `sam.${n}@example.invalid` : `+447700900${n}`;
  return {
    async writes(body: string, media: InboundMedia[] = []) {
      clock += 60_000;
      if (channel === 'email') {
        const id = randomUUID();
        providers.email.inbox.set(id, {
          id,
          from: address,
          to: [business.businessEmail],
          subject: 'Leaking tap',
          text: body,
          html: null,
          headers: {},
          messageId: `<${id}@example.invalid>`,
          attachments: [],
        });
        const arrived = await receiveEmail(t.db, business, { emailId: id }, { email: providers.email, now });
        if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
        return arrived;
      }
      const arrived = await receiveMessage(
        t.db,
        business,
        {
          channel,
          from: channel === 'whatsapp' ? `whatsapp:${address}` : address,
          to: channel === 'whatsapp' ? `whatsapp:${business.businessPhone}` : business.businessPhone,
          body,
          media,
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
      return arrived;
    },
    /** Each message we sent them, in order: a WhatsApp bubble, a text, or an email's words. */
    heard: () =>
      channel === 'email'
        ? providers.email.sent.filter((m) => m.to === address).map((m) => m.text)
        : providers.messaging.sent
            .filter((m) => m.to === address && m.channel === channel)
            .map((m) => m.body),
  };
}

/** How the offer sits on the first reply: WhatsApp's last bubble, a text's last line, the paragraph before an email's sign-off. */
function offered(channel: Channel, heard: string[]): boolean {
  const last = heard.at(-1) ?? '';
  if (channel === 'whatsapp') return last === REMINDER_OPT_OUT_LINE;
  if (channel === 'sms') return last.endsWith(`\n${REMINDER_OPT_OUT_LINE}`);
  return last.endsWith(`\n\n${REMINDER_OPT_OUT_LINE}\n\n${EMAIL_SIGN_OFF}`);
}

const offers = (heard: string[]) => heard.filter((said) => said.includes(REMINDER_OPT_OUT_LINE)).length;

describe.each<Channel>(['whatsapp', 'sms', 'email'])('on %s', (channel) => {
  it("puts the offer on the lead agent's first reply, and on no reply after it", async () => {
    const them = customer(channel);
    await them.writes('My kitchen tap is dripping');
    await work();
    expect(them.heard().join('\n')).toContain(WORDS);
    expect(offered(channel, them.heard())).toBe(true);
    const replied = them.heard().length;

    await them.writes('It drips from the spout');
    await work();
    expect(them.heard().length).toBeGreaterThan(replied);
    expect(offers(them.heard())).toBe(1);
  });
});

// The router greets a bare hello on WhatsApp only; by text or email the lead agent answers it, as above.
it("puts the offer under the router's WhatsApp greeting, and on no reply after it", async () => {
  const them = customer('whatsapp');
  await them.writes('Hi');
  await work();
  expect(them.heard().join('\n')).toContain(DEFAULT_FIXED_LINES.greeting);
  expect(offered('whatsapp', them.heard())).toBe(true);
  const greeted = them.heard().length;

  await them.writes('My kitchen tap is dripping');
  await work();
  expect(them.heard().slice(greeted).join('\n')).toContain(WORDS);
  expect(offers(them.heard())).toBe(1);
});

it("puts the offer on the desk's first WhatsApp reply, and not on its reply to the photos sent after it", async () => {
  const them = customer('whatsapp');
  const asked = await them.writes('My kitchen tap is dripping');
  await work();
  expect(them.heard().at(-1)).toBe(REMINDER_OPT_OUT_LINE);
  const replied = them.heard().length;

  await them.writes('', [{ contentType: image.contentType, ref: 'photo' }]);
  await work();
  await work();
  expect(them.heard().length).toBeGreaterThan(replied);
  expect(offers(them.heard())).toBe(1);

  // The desk's own record of what it said holds the offer once, on its first reply.
  const held = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, asked.partyId));
  const said = held!.file.turns.filter((turn) => turn.direction === 'outbound');
  expect(said.map((turn) => turn.body.includes(REMINDER_OPT_OUT_LINE))).toEqual([
    true,
    ...said.slice(1).map(() => false),
  ]);
});
