/**
 * Open call cards today's rules would not raise are closed by the system (the approved call-card
 * rules, 5 Dec 2026: "Open call cards these rules would not raise are closed by the system"). The
 * cards here are raised as the desk raised them before those rules. Every person is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CALL_CARDS_ACTOR, exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseCallToReconcile, raiseException } from '@handy-os/desk';
import { raiseCallTask } from '@handy-os/scheduling';
import { beginInboundCall, onInboundDialEnded, type BridgeDeps } from './call-bridge';
import { closeCallCards } from './call-card-sweep';
import { receiveMessage, recordCallRecording, recordCallStatus } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { createFakeVoiceProvider } from './providers/voice-fakes';
import { RECORDING_COPY_ACTOR } from './recording-copy';
import { setTestSetting } from './test-settings';

/** Tuesday 6 October 2026, 10:00 BST. */
const RAISED = new Date('2026-10-06T09:00:00Z');
const LATER = new Date('2026-10-06T10:00:00Z');
const SWEPT = new Date('2026-10-07T09:00:00Z');
const BEFORE_THE_RULES = systemActor('call-bridge');

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 600;
/** The bridge's clock moves on between reading a call's end and sending what follows it. */
let ticks = 0;

const deps = (): BridgeDeps => ({
  publicBaseUrl: 'https://api.handy.example.invalid',
  now: () => new Date(RAISED.getTime() + ticks++ * 1000),
  providers,
  voice: createFakeVoiceProvider(),
});

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  await setTestSetting(
    t.db,
    business,
    'comms.approved_templates',
    { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
    RAISED,
  );
  await setTestSetting(t.db, business, 'call.ben_e164', '+441632960812', RAISED);
});
afterAll(() => t.close());

const phone = () => `+447700900${serial++}`;

async function wrote(from: string, at: Date): Promise<string> {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'sms',
      from,
      to: business.businessPhone,
      body: 'The tap still drips',
      providerMessageId: randomUUID(),
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(JSON.stringify(arrived));
  return arrived.conversationId;
}

async function missed(from: string) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(t.db, business, { callSid, from, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{ id: string; conversation_id: string }>(
    'select id, conversation_id from bridge_calls where parent_call_sid = $1',
    [callSid],
  );
  await onInboundDialEnded(
    t.db,
    business,
    bridge!.id,
    'business',
    { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
    deps(),
  );
  return { bridgeId: bridge!.id, conversationId: bridge!.conversation_id };
}

const raise = (input: {
  key: string;
  reason: Parameters<typeof raiseException>[1]['reason'];
  conversationId: string;
  callback?: { startsAt: string; endsAt: string };
}) =>
  withBusiness(t.db, business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: input.reason,
      key: input.key,
      conversationId: input.conversationId,
      jobId: null,
      context: input.callback ? { callback: input.callback } : {},
      by: BEFORE_THE_RULES,
      at: RAISED,
    }),
  );

const sweep = () => closeCallCards(t.db, business, { now: SWEPT });

/** Whether the card is still open, or who closed it. */
async function state(key: string): Promise<string> {
  const [card] = await t.admin<{ resolved_by: string | null }>(
    'select resolved_by from exceptions where business_id = $1 and public_key = $2',
    [business.businessId, key],
  );
  if (!card) throw new Error(`no card ${key}`);
  return card.resolved_by ?? 'open';
}

describe('the call cards the rules would not raise', () => {
  it('closes "Call back now." once the customer has written, and leaves it where they have not', async () => {
    const [replied, silent] = [phone(), phone()];
    const answered = await wrote(replied, LATER);
    const quiet = await wrote(silent, new Date(RAISED.getTime() - 60_000));
    await raise({ key: `miss:${answered}`, reason: 'call_back_now', conversationId: answered });
    await raise({ key: `miss:${quiet}`, reason: 'call_back_now', conversationId: quiet });
    await sweep();
    expect(await state(`miss:${answered}`)).toBe(CALL_CARDS_ACTOR);
    expect(await state(`miss:${quiet}`)).toBe('open');
    expect(await sweep()).toBe(0);
  });

  it('closes a booked callback only once its time has passed and the customer has written', async () => {
    const conversationId = await wrote(phone(), LATER);
    const at = (iso: string) => ({
      startsAt: iso,
      endsAt: new Date(Date.parse(iso) + 30 * 60_000).toISOString(),
    });
    await raise({
      key: `passed:${conversationId}`,
      reason: 'callback_booked',
      conversationId,
      callback: at('2026-10-06T13:00:00.000Z'),
    });
    await raise({
      key: `to-come:${conversationId}`,
      reason: 'callback_booked',
      conversationId,
      callback: at('2026-10-08T13:00:00.000Z'),
    });
    await sweep();
    expect(await state(`passed:${conversationId}`)).toBe(CALL_CARDS_ACTOR);
    expect(await state(`to-come:${conversationId}`)).toBe('open');
  });

  it('closes an unclear-call card once a message has reached them since the call', async () => {
    // The missed-call text reaches the first caller; with no approved template nothing reaches the second.
    const reached = await missed(phone());
    await raise({
      key: `call_fit:${reached.bridgeId}`,
      reason: 'call_fit_uncertain',
      conversationId: reached.conversationId,
    });
    await setTestSetting(t.db, business, 'comms.approved_templates', {}, RAISED);
    const unreached = await missed(phone());
    await raise({
      key: `call_fit:${unreached.bridgeId}`,
      reason: 'call_fit_uncertain',
      conversationId: unreached.conversationId,
    });
    await sweep();
    expect(await state(`call_fit:${reached.bridgeId}`)).toBe(CALL_CARDS_ACTOR);
    expect(await state(`call_fit:${unreached.bridgeId}`)).toBe('open');
  });

  it('closes a wordless recording’s card, and keeps a failed dial and a recording the queue gave up on', async () => {
    const conversationId = await wrote(phone(), LATER);
    const reconcile = async (status: 'completed' | 'failed', by: ReturnType<typeof systemActor>) => {
      const providerCallId = `CA${randomUUID().replaceAll('-', '')}`;
      const call = await recordCallStatus(t.db, business, {
        providerCallId,
        direction: 'inbound',
        from: phone(),
        to: business.businessPhone,
        status,
        durationSeconds: status === 'completed' ? 40 : null,
      });
      if (!('callId' in call)) throw new Error(JSON.stringify(call));
      if (status === 'completed')
        await recordCallRecording(t.db, business, { providerCallId, recordingId: `RE${randomUUID()}` });
      await withBusiness(t.db, business, (scope) =>
        raiseCallToReconcile(scope, { callId: call.callId, conversationId, jobId: null, by, at: RAISED }),
      );
      return exceptionKey.callToReconcile(call.callId);
    };
    const wordless = await reconcile('completed', BEFORE_THE_RULES);
    const failedDial = await reconcile('failed', BEFORE_THE_RULES);
    const gaveUp = await reconcile('completed', RECORDING_COPY_ACTOR);
    await sweep();
    expect(await state(wordless)).toBe(CALL_CARDS_ACTOR);
    expect(await state(failedDial)).toBe('open');
    expect(await state(gaveUp)).toBe('open');
  });

  it('closes a call task for a new lead, and keeps a web form’s and a silent missed caller’s', async () => {
    const task = (conversationId: string, formFields: string[]) =>
      withBusiness(t.db, business, (scope) =>
        raiseCallTask(scope, {
          conversationId,
          jobId: null,
          mediaCount: 0,
          formFields,
          at: RAISED,
          mustRing: true,
        }),
      );
    const written = await wrote(phone(), new Date(RAISED.getTime() - 60_000));
    const form = await wrote(phone(), new Date(RAISED.getTime() - 60_000));
    const silent = (await missed(phone())).conversationId;
    await task(written, []);
    await task(form, ['job', 'postcode']);
    await task(silent, []);
    await sweep();
    expect(await state(exceptionKey.callTask(written))).toBe(CALL_CARDS_ACTOR);
    expect(await state(exceptionKey.callTask(form))).toBe('open');
    expect(await state(exceptionKey.callTask(silent))).toBe('open');
  });

  it('closes the chat-before-the-call card once its call has ended, and not while it still rings', async () => {
    const [over, ringing] = [phone(), phone()];
    await wrote(over, new Date(RAISED.getTime() - 60_000));
    await wrote(ringing, new Date(RAISED.getTime() - 60_000));
    const ended = await missed(over);
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    await beginInboundCall(t.db, business, { callSid, from: ringing, to: business.businessPhone }, deps());
    const [live] = await t.admin<{ id: string }>('select id from bridge_calls where parent_call_sid = $1', [
      callSid,
    ]);
    expect(await state(`call_thread:${ended.bridgeId}`)).toBe('open');
    expect(await state(`call_thread:${live!.id}`)).toBe('open');
    await sweep();
    expect(await state(`call_thread:${ended.bridgeId}`)).toBe(CALL_CARDS_ACTOR);
    expect(await state(`call_thread:${live!.id}`)).toBe('open');
  });
});
