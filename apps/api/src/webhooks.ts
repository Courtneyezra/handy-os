/**
 * The channel routes: where a provider's webhook, or the web form, becomes a turn.
 *
 *   POST /webhooks/twilio/:businessId/messages           an inbound WhatsApp or SMS
 *   POST /webhooks/twilio/:businessId/message-status     what became of a message we sent
 *   POST /webhooks/twilio/:businessId/voice-status       a call changed state
 *   POST /webhooks/twilio/:businessId/recording-status   a call's recording is ready
 *   POST /webhooks/twilio/:businessId/voice              an inbound call to the business number
 *   POST /webhooks/twilio/:businessId/sip-outbound       a call the office softphone dialled itself
 *   POST /webhooks/twilio/:businessId/bridge/:bridgeId/… one leg of a bridged call
 *   POST /webhooks/resend/:businessId/inbound-email      an email arrived
 *   POST /v1/forms/:businessId/enquiry                   the web form
 *
 * The URL names the business, so every arrival is tagged to one business before anything is read,
 * and the handlers in @handy-os/comms refuse an arrival for an address that business does not hold.
 *
 * A WhatsApp or SMS message whose intake throws is kept and answered 200, and the queue takes it in
 * again (comms, inbound-receipts.ts).
 *
 * Every provider webhook proves itself before a field of it is read. The signature is checked over
 * the body exactly as it arrived, against the business's own secret and the URL the provider was
 * told to call (`publicBaseUrl`, never a header the caller controls). Each check fails closed:
 *
 *   503  the business has no secret for that provider. Nothing is accepted: an unset secret is a
 *        refusal, never a pass.
 *   403  the signature is missing or does not verify (or, for Resend, is stamped more than five
 *        minutes from now: an old request replayed).
 *
 * A replay inside that tolerance, or a provider retrying, is answered 200 and records nothing: the
 * provider's message id is one turn.
 *
 * The web form is not a provider and carries no signature: it is a public page's POST. It is held
 * to a strict shape and a size, and a phone number that does not parse to E.164 is sent back to be
 * corrected rather than stored.
 *
 * These are plain `Request` to `Response` functions. The production server mounts them
 * (`src/production.ts`) ahead of the login middleware.
 *
 * Clerk's webhook (`handleClerkWebhook`) is mounted apart from the routes in the same way: it takes
 * the raw body and is authenticated by its signature, not by a session.
 */
import {
  beginInboundCall,
  beginOfficeDial,
  deliveryReported,
  HANGUP_TWIML,
  noteBridgeRecording,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onVoicemailLeft,
  onBridgeNotice,
  onBridgeWhisper,
  onOfficeAnswered,
  onCustomerAnswered,
  onCustomerMachine,
  onOfficeMachine,
  onCustomerDialEnded,
  onInboundDialEnded,
  parseMailbox,
  receiveEmail,
  sentToOurMailbox,
  receiveForm,
  receiveMessage,
  keepInboundForRetry,
  type InboundDeps,
  type InboundMessage,
  recordCallRecording,
  recordCallStatus,
  keepStaffEmail,
  sipDialledNumber,
  verifySvixSignature,
  verifyTwilioSignature,
  type CallTranscriber,
  type InboundMedia,
  type ReceivedEmail,
  type Providers,
  type VoiceProvider,
} from '@handy-os/comms';
import {
  FormEnquiryRequest,
  isUuid,
  liveOffer,
  offerNamedByWords,
  systemActor,
  type CallStatus,
  type StagingAllowlist,
  STAGING_DEMO_CUSTOMER,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  parsePhone,
  parseEmail,
  applyClerkWebhook,
  ClerkWebhookNotConfiguredError,
  ClerkWebhookVerificationError,
  verifyClerkWebhook,
} from '@handy-os/identity';
import { readOffers, requeueRefusedQuoteLink } from '@handy-os/quoting';
import { noteBalanceNoticeUnreached, type ObjectStore } from '@handy-os/money';
import type { Auth } from './auth';
/** One business's provider secrets. Where they are kept is the host's concern; they are never in the database. */
export interface ChannelSecrets {
  /** The auth token of the Twilio account the business's number is on. */
  twilioAuthToken?: string | null;
  /** The signing secret (`whsec_...`) of the business's Resend inbound webhook. */
  resendWebhookSecret?: string | null;
}

export interface ChannelRouteDeps {
  db: Database;
  stagingAllowlist?: StagingAllowlist;
  /** The origin providers were told to call, e.g. `https://api.example.invalid`. */
  publicBaseUrl: string;
  /** The business's secrets, or null when it has none. */
  secretsFor(businessId: string): Promise<ChannelSecrets | null> | ChannelSecrets | null;
  /** The business's providers: what a failed WhatsApp falls back through, and where a received email is read. */
  providersFor(businessId: string): Providers;
  /** Where a kept staff email's attachments are copied. Absent, the email log keeps nothing. */
  emailLogStore?: ObjectStore;
  now?: () => Date;
  /** Turns a stored recording into words on the job. Absent, the recording is kept without a transcript. */
  transcriber?: CallTranscriber;
  /** Whether a call leg may dial a number. Absent, any number may. */
  dialAllowed?: (phone: string) => boolean;
  /** What hangs up the office's voicemail when it answers. Absent, the greeting plays on while the text goes. */
  voice?: VoiceProvider;
  /** Told of a failure behind a route. It is given the route and the error, never a body. */
  onError?: (error: unknown, route: string) => void;
  /**
   * The web app's origin, when the enquiry form is served somewhere else. Set, the form route
   * answers that origin and a preflight. Unset, the form route adds no CORS headers.
   */
  webBaseUrl?: string;
}

/** A provider's webhook is small. Anything bigger is not one. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;
export const MAX_FORM_BYTES = 32 * 1024;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const empty = (status = 204): Response => new Response(null, { status });
/** An empty TwiML answer: Twilio is told nothing to say back. */
const twiml = (): Response =>
  new Response('<?xml version="1.0" encoding="UTF-8"?><Response/>', {
    status: 200,
    headers: { 'content-type': 'text/xml' },
  });
/** A TwiML document the bridge built. */
const xml = (body: string): Response =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/xml' } });

/** A voice route whose answer is TwiML. A throw hangs up, so Twilio does not retry into a connect. */
const TWIML_ROUTES = new Set([
  'voice',
  'sip-outbound',
  'answer',
  'dialled',
  'inbound-result',
  'notice',
  'whisper',
  'direct',
  'accept',
  'voicemail',
]);

/** The body as it arrived, or null when it is over the limit. Reading stops at the limit. */
export async function rawBody(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Fields = URLSearchParams;
const field = (fields: Fields, name: string): string => (fields.get(name) ?? '').trim();

const TWILIO_CALL_STATUS: Readonly<Record<string, CallStatus>> = {
  queued: 'queued',
  initiated: 'queued',
  ringing: 'ringing',
  'in-progress': 'in_progress',
  completed: 'completed',
  busy: 'busy',
  'no-answer': 'no_answer',
  failed: 'failed',
  canceled: 'canceled',
};

/** Where one of a message's media can be fetched from, as a path: never the URL itself. */
function twilioMedia(fields: Fields, messageSid: string): InboundMedia[] {
  const count = Math.min(Number(field(fields, 'NumMedia')) || 0, 10);
  const media: InboundMedia[] = [];
  for (let i = 0; i < count; i++) {
    const mediaSid = /\/Media\/(ME[0-9a-fA-F]{32})\b/.exec(field(fields, `MediaUrl${i}`))?.[1] ?? String(i);
    media.push({
      contentType: field(fields, `MediaContentType${i}`) || 'application/octet-stream',
      ref: `twilio/messages/${messageSid}/media/${mediaSid}`,
    });
  }
  return media;
}

type TwilioRoute = 'messages' | 'message-status' | 'voice-status' | 'recording-status';

/**
 * The channel routes as one function: a `Request` in, a `Response` out. An address it does not
 * serve is a 404, so it can sit in front of, or behind, whatever else the API grows.
 */
export function createChannelRoutes(deps: ChannelRouteDeps): (request: Request) => Promise<Response> {
  const base = deps.publicBaseUrl.replace(/\/+$/, '');
  // The offer a contact names counts only while it is live: a page cached past the close, or a key
  // nobody holds, is accepted and ignored, so a form never fails over an offer.
  const inbound: InboundDeps = {
    now: deps.now,
    offerOf: async (scope, claim, at) => {
      const offers = await readOffers(scope);
      if (claim.channel === 'form') {
        const live = liveOffer(offers, at);
        return live && live.key === claim.offer ? live.key : null;
      }
      return offerNamedByWords(offers, claim.body, at)?.key ?? null;
    },
  };
  const phoneAllowed = (raw: string) =>
    !deps.stagingAllowlist || deps.stagingAllowlist.phones.includes(parsePhone(raw) ?? '');
  const emailAllowed = (raw: string) =>
    !deps.stagingAllowlist || deps.stagingAllowlist.emails.includes(parseEmail(raw) ?? '');
  // The enquiry form may be on another origin. Unset, its answers carry no CORS headers.
  const formCors: Record<string, string> = deps.webBaseUrl
    ? {
        'access-control-allow-origin': new URL(deps.webBaseUrl).origin,
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'content-type, accept',
        vary: 'origin',
      }
    : {};
  const formJson = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...formCors },
    });

  /** The signed form, or the refusal. Nothing in the body is read until the signature verifies. */
  async function twilioFields(businessId: string, request: Request, url: URL): Promise<Fields | Response> {
    const body = await rawBody(request, MAX_WEBHOOK_BYTES);
    if (body === null) return json(413, { error: 'too large' });
    const secrets = await deps.secretsFor(businessId);
    if (!secrets?.twilioAuthToken)
      return json(503, { error: 'this webhook has no secret set and accepts nothing' });
    const signed = verifyTwilioSignature({
      authToken: secrets.twilioAuthToken,
      url: `${base}${url.pathname}${url.search}`,
      rawBody: body,
      signature: request.headers.get('x-twilio-signature'),
    });
    if (!signed) return json(403, { error: 'signature does not verify' });
    return new URLSearchParams(body);
  }

  function bridgeDeps(businessId: string) {
    return {
      publicBaseUrl: base,
      ...(deps.now ? { now: deps.now } : {}),
      providers: deps.providersFor(businessId),
      ...(deps.transcriber ? { transcriber: deps.transcriber } : {}),
      ...(deps.dialAllowed ? { dialAllowed: deps.dialAllowed } : {}),
      ...(deps.voice ? { voice: deps.voice } : {}),
    };
  }

  function seconds(fields: Fields, name: string): number | null {
    const raw = field(fields, name);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : null;
  }

  async function handleBridge(
    route: string,
    businessId: string,
    bridgeId: string,
    fields: Fields,
    url: URL,
  ): Promise<Response> {
    const context = { businessId };
    const callDeps = bridgeDeps(businessId);
    if (route === 'voice') {
      if (!phoneAllowed(field(fields, 'From'))) return xml(HANGUP_TWIML);
      return xml(
        await beginInboundCall(
          deps.db,
          context,
          { callSid: field(fields, 'CallSid'), from: field(fields, 'From'), to: field(fields, 'To') },
          callDeps,
        ),
      );
    }
    if (route === 'sip-outbound') {
      // The softphone's SIP domain posts here: `From` is the softphone, `To` carries what it dialled.
      // Staging keeps no number off its list, so one is refused before the bridge sees it.
      const dialledNumber = sipDialledNumber(field(fields, 'To'));
      if (dialledNumber && !phoneAllowed(dialledNumber)) return xml(HANGUP_TWIML);
      return xml(
        await beginOfficeDial(
          deps.db,
          context,
          { callSid: field(fields, 'CallSid'), from: field(fields, 'From'), to: field(fields, 'To') },
          callDeps,
        ),
      );
    }
    if (route === 'answer') {
      return xml(
        await onAssigneeAnswered(
          deps.db,
          context,
          bridgeId,
          { answeredBy: field(fields, 'AnsweredBy') || null, callSid: field(fields, 'CallSid') || null },
          callDeps,
        ),
      );
    }
    if (route === 'status') {
      await onAssigneeStatus(
        deps.db,
        context,
        bridgeId,
        {
          callStatus: field(fields, 'CallStatus'),
          callSid: field(fields, 'CallSid') || null,
          durationSeconds: seconds(fields, 'CallDuration'),
        },
        callDeps,
      );
      return empty();
    }
    if (route === 'customer') {
      await onCustomerAnswered(
        deps.db,
        context,
        bridgeId,
        {
          callStatus: field(fields, 'CallStatus'),
          callSid: field(fields, 'CallSid') || null,
          durationSeconds: seconds(fields, 'CallDuration'),
        },
        callDeps,
      );
      return empty();
    }
    if (route === 'amd') {
      // One address for both: the customer's leg of a call placed, and the office's of one coming in.
      // Each reads only its own direction.
      const answer = {
        answeredBy: field(fields, 'AnsweredBy') || null,
        callSid: field(fields, 'CallSid') || null,
      };
      await onCustomerMachine(deps.db, context, bridgeId, answer, callDeps);
      await onOfficeMachine(deps.db, context, bridgeId, answer, callDeps);
      return empty();
    }
    if (route === 'dialled') {
      return xml(
        await onCustomerDialEnded(
          deps.db,
          context,
          bridgeId,
          {
            dialStatus: field(fields, 'DialCallStatus'),
            callStatus: field(fields, 'CallStatus') || null,
            dialCallSid: field(fields, 'DialCallSid') || null,
            durationSeconds: seconds(fields, 'DialCallDuration'),
          },
          callDeps,
        ),
      );
    }
    if (route === 'inbound-result') {
      return xml(
        await onInboundDialEnded(
          deps.db,
          context,
          bridgeId,
          url.searchParams.get('leg') ?? '',
          {
            dialStatus: field(fields, 'DialCallStatus'),
            callStatus: field(fields, 'CallStatus') || null,
            dialCallSid: field(fields, 'DialCallSid') || null,
            durationSeconds: seconds(fields, 'DialCallDuration'),
          },
          callDeps,
        ),
      );
    }
    if (route === 'notice') return xml(await onBridgeNotice(deps.db, context, bridgeId));
    if (route === 'accept')
      return xml(await onBridgeAccepted(deps.db, context, bridgeId, field(fields, 'Digits'), callDeps));
    if (route === 'voicemail') return xml(await onVoicemailLeft(deps.db, context, bridgeId));
    if (route === 'direct') return xml(await onOfficeAnswered(deps.db, context, bridgeId, callDeps));
    return xml(await onBridgeWhisper(deps.db, context, bridgeId, callDeps));
  }

  async function twilio(
    route: TwilioRoute,
    businessId: string,
    request: Request,
    url: URL,
  ): Promise<Response> {
    const parsed = await twilioFields(businessId, request, url);
    if (parsed instanceof Response) return parsed;
    const fields = parsed;
    const context = { businessId };
    if (route === 'messages') {
      const messageSid = field(fields, 'MessageSid');
      if (!messageSid) return json(400, { error: 'a message without a MessageSid' });
      const from = field(fields, 'From');
      if (!phoneAllowed(from)) return json(403, { error: 'sender not allowlisted' });
      const message: InboundMessage = {
        channel: /^whatsapp:/i.test(from) ? 'whatsapp' : 'sms',
        from,
        to: field(fields, 'To'),
        body: fields.get('Body') ?? '',
        providerMessageId: messageSid,
        profileName: field(fields, 'ProfileName') || null,
        media: twilioMedia(fields, messageSid),
      };
      let result;
      try {
        result = await receiveMessage(deps.db, context, message, inbound);
      } catch (error) {
        // Twilio does not by itself deliver a message again, so it is kept for the queue before the
        // success answer. A message that cannot be kept either throws on, to the 500 below.
        await keepInboundForRetry(deps.db, context, message, error, inbound);
        deps.onError?.(error, 'twilio/messages');
        return twiml();
      }
      // A number that is not this business's is a misconfiguration worth a line in Twilio's own log.
      if (result.outcome === 'refused' && result.reason === 'not_our_address')
        return json(422, { error: result.reason });
      return twiml();
    }
    if (route === 'message-status') {
      const status = field(fields, 'MessageStatus').toLowerCase();
      const reported =
        status === 'delivered' || status === 'read'
          ? 'delivered'
          : status === 'failed' || status === 'undelivered'
            ? 'failed'
            : ['accepted', 'queued', 'sending', 'sent'].includes(status)
              ? 'accepted'
              : null;
      const deliveryId = field(fields, 'MessageSid');
      if (!reported || !deliveryId) return empty();
      const code = Number(field(fields, 'ErrorCode'));
      const outcome = await deliveryReported(
        deps.db,
        context,
        {
          deliveryId,
          status: reported,
          code: Number.isInteger(code) && code > 0 ? code : null,
          ...(url.searchParams.has('turnId') &&
          ['whatsapp', 'sms'].includes(url.searchParams.get('channel') ?? '')
            ? {
                correlation: {
                  turnId: url.searchParams.get('turnId')!,
                  channel: url.searchParams.get('channel') as 'whatsapp' | 'sms',
                },
              }
            : {}),
        },
        { providers: deps.providersFor(businessId), now: deps.now },
      );
      // A balance notice that now reached the customer on no channel puts its invoice on the operator's
      // list; a quote link WhatsApp refused is queued to go another way.
      if (outcome.outcome === 'failed' || (outcome.outcome === 'unchanged' && outcome.idempotencyKey))
        await withBusiness(deps.db, context, async (scope) => {
          const at = deps.now?.() ?? new Date();
          const idempotencyKey = outcome.idempotencyKey ?? null;
          await noteBalanceNoticeUnreached(scope, { idempotencyKey, by: systemActor('invoice'), at });
          await requeueRefusedQuoteLink(scope, { turnId: outcome.turnId, idempotencyKey, at });
        });
      return empty();
    }
    if (route === 'voice-status') {
      const outbound = field(fields, 'Direction').toLowerCase().startsWith('outbound');
      if (!phoneAllowed(field(fields, outbound ? 'To' : 'From')))
        return json(403, { error: 'sender not allowlisted' });
      const status = TWILIO_CALL_STATUS[field(fields, 'CallStatus').toLowerCase()];
      const providerCallId = field(fields, 'CallSid');
      if (!status || !providerCallId)
        return json(400, { error: 'a call status without a CallSid or a known CallStatus' });
      const duration = Number(field(fields, 'CallDuration'));
      const result = await recordCallStatus(
        deps.db,
        context,
        {
          providerCallId,
          direction: field(fields, 'Direction').toLowerCase().startsWith('outbound') ? 'outbound' : 'inbound',
          from: field(fields, 'From'),
          to: field(fields, 'To'),
          status,
          durationSeconds:
            Number.isInteger(duration) && duration >= 0 && field(fields, 'CallDuration') ? duration : null,
        },
        inbound,
      );
      return result.outcome === 'refused' ? json(422, { error: result.reason }) : empty();
    }
    const providerCallId = field(fields, 'CallSid');
    const recordingId = field(fields, 'RecordingSid');
    if (!providerCallId || !recordingId)
      return json(400, { error: 'a recording without a CallSid or a RecordingSid' });
    if (field(fields, 'RecordingStatus').toLowerCase() !== 'completed') return empty();
    const result = await recordCallRecording(deps.db, context, {
      providerCallId,
      recordingId,
      source: field(fields, 'RecordingSource') || null,
    });
    // A recording for a call we have no record of: said plainly, so it shows in the provider's log.
    if (result.outcome === 'refused') return json(409, { error: result.reason });
    const bridge = bridgeDeps(businessId);
    delete bridge.transcriber;
    // Attach now; the durable queue transcribes after the recording copy succeeds.
    await noteBridgeRecording(deps.db, context, providerCallId, bridge);
    return empty();
  }

  async function resendInboundEmail(businessId: string, request: Request): Promise<Response> {
    const body = await rawBody(request, MAX_WEBHOOK_BYTES);
    if (body === null) return json(413, { error: 'too large' });
    const secrets = await deps.secretsFor(businessId);
    if (!secrets?.resendWebhookSecret)
      return json(503, { error: 'this webhook has no secret set and accepts nothing' });
    const signed = verifySvixSignature({
      secret: secrets.resendWebhookSecret,
      id: request.headers.get('svix-id'),
      timestamp: request.headers.get('svix-timestamp'),
      signature: request.headers.get('svix-signature'),
      rawBody: body,
      ...(deps.now ? { now: deps.now() } : {}),
    });
    if (!signed) return json(403, { error: 'signature does not verify' });

    let event: { type?: unknown; data?: { email_id?: unknown; tags?: { handy_turn_id?: unknown } } };
    try {
      event = JSON.parse(body) as typeof event;
    } catch {
      return json(400, { error: 'not JSON' });
    }
    const status =
      event?.type === 'email.sent'
        ? 'accepted'
        : event?.type === 'email.delivered'
          ? 'delivered'
          : event?.type === 'email.failed' || event?.type === 'email.bounced'
            ? 'failed'
            : null;
    if (status) {
      const deliveryId = typeof event.data?.email_id === 'string' ? event.data.email_id.trim() : '';
      if (!deliveryId) return json(400, { error: 'email status without an email_id' });
      const turnId = event.data?.tags?.handy_turn_id;
      const outcome = await deliveryReported(
        deps.db,
        { businessId },
        {
          deliveryId,
          status,
          ...(typeof turnId === 'string' ? { correlation: { turnId, channel: 'email' as const } } : {}),
        },
        { providers: deps.providersFor(businessId), now: deps.now },
      );
      if (outcome.outcome === 'failed' || (outcome.outcome === 'unchanged' && outcome.idempotencyKey))
        await withBusiness(deps.db, { businessId }, (scope) =>
          noteBalanceNoticeUnreached(scope, {
            idempotencyKey: outcome.idempotencyKey ?? null,
            by: systemActor('invoice'),
            at: deps.now?.() ?? new Date(),
          }),
        );
      return json(200, { ok: true, outcome: outcome.outcome });
    }
    if (event?.type !== 'email.received') return json(200, { ok: true, ignored: 'event_type' });
    const emailId = typeof event.data?.email_id === 'string' ? event.data.email_id.trim() : '';
    if (!emailId) return json(400, { error: 'email.received without an email_id' });
    let result;
    try {
      const provider = deps.providersFor(businessId).email;
      // The desk and the email log read the one email, whichever asks first.
      let fetched: Promise<ReceivedEmail> | undefined;
      let email: typeof provider = {
        ...provider,
        fetchReceived: (id) => (fetched ??= provider.fetchReceived(id)),
      };
      if (deps.stagingAllowlist) {
        const received = await email.fetchReceived(emailId);
        // Mail for the other environment's mailbox reaches this webhook too; its sender is nobody's
        // tester, and a refusal would only have the provider send it again.
        if (!(await sentToOurMailbox(deps.db, { businessId }, received)))
          return json(200, { ok: true, outcome: 'refused', reason: 'not_our_address' });
        const fromHeader = Object.entries(received.headers).find(
          ([key]) => key.toLowerCase() === 'from',
        )?.[1];
        for (const raw of [received.from, ...(fromHeader === undefined ? [] : [fromHeader])]) {
          if (!emailAllowed(parseMailbox(raw.replace(/\r?\n[ \t]+/g, ' ')).address ?? ''))
            return json(403, { error: 'sender not allowlisted' });
        }
        email = {
          ...email,
          fetchReceived: async () => ({
            ...received,
            from: parseMailbox(received.from).address!,
            headers: Object.fromEntries(
              Object.entries(received.headers).map(([key, value]) => [
                key,
                key.toLowerCase() === 'from'
                  ? parseMailbox(value.replace(/\r?\n[ \t]+/g, ' ')).address!
                  : value,
              ]),
            ),
          }),
        };
      }
      result = await receiveEmail(deps.db, { businessId }, { emailId }, { email, now: deps.now });
      // Only production keeps staff mail (staging holds no real person's mail). The desk has the
      // email first, so a log that cannot keep it answers 502 without holding mail back from the
      // desk; the retry finds the desk's turn a duplicate and keeps the log's copy.
      if (!deps.stagingAllowlist && deps.emailLogStore)
        await keepStaffEmail(deps.db, { businessId }, await email.fetchReceived(emailId), 'webhook', {
          email: provider,
          store: deps.emailLogStore,
          ...(deps.now ? { now: deps.now } : {}),
        });
    } catch (error) {
      // The desk's turn may already be recorded when only the log failed; the retry finds it a duplicate and keeps the log's copy.
      deps.onError?.(error, 'resend/inbound-email');
      return json(502, { error: 'the received email could not be read or kept; retry later' });
    }
    // Resend sends every email the account receives to every webhook, so mail for another mailbox
    // (the other environment's, on a shared receiving domain) is answered 200 and kept nowhere:
    // a refusal would have it sent again and again.
    if (result.outcome === 'refused' && result.reason === 'not_our_address')
      return json(200, { ok: true, outcome: result.outcome, reason: result.reason });
    return json(200, { ok: true, outcome: result.outcome });
  }

  async function formEnquiry(businessId: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return formJson(415, { error: 'the form posts JSON' });
    const body = await rawBody(request, MAX_FORM_BYTES);
    if (body === null) return formJson(413, { error: 'too large' });
    let parsed;
    try {
      parsed = FormEnquiryRequest.safeParse(JSON.parse(body));
    } catch {
      return formJson(400, { error: 'not JSON' });
    }
    if (!parsed.success)
      return formJson(422, {
        error: 'invalid',
        fields: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'form')))],
      });
    // Staging's daily demo loop posts this one invented pair, and only the pair: a stranger who
    // borrows its number or its address with anything else is still refused.
    const demoLoop =
      !!deps.stagingAllowlist &&
      parsePhone(parsed.data.phone ?? '') === STAGING_DEMO_CUSTOMER.phone &&
      parseEmail(parsed.data.email ?? '') === STAGING_DEMO_CUSTOMER.email;
    if (
      !demoLoop &&
      ((parsed.data.phone && !phoneAllowed(parsed.data.phone)) ||
        (parsed.data.email && !emailAllowed(parsed.data.email)))
    )
      return formJson(403, { error: 'sender not allowlisted' });
    const result = await receiveForm(deps.db, { businessId }, parsed.data, inbound);
    if (result.outcome === 'refused') {
      if (result.reason === 'unknown_business') return formJson(404, { error: 'not found' });
      const fields = { unparseable_phone: ['phone'], unparseable_email: ['email'] }[
        result.reason as string
      ] ?? ['phone', 'email'];
      return formJson(422, { error: result.reason, fields });
    }
    // The same answer whether or not the person was already on record: the form tells nobody that.
    return formJson(result.outcome === 'duplicate' ? 200 : 201, { ok: true });
  }

  return async (request) => {
    const url = new URL(request.url);
    const bridge =
      /^\/webhooks\/twilio\/([^/]+)\/bridge\/([^/]+)\/(answer|status|customer|amd|dialled|inbound-result|notice|whisper|direct|accept|voicemail)$/.exec(
        url.pathname,
      );
    const voice = /^\/webhooks\/twilio\/([^/]+)\/(voice|sip-outbound)$/.exec(url.pathname);
    if (bridge || voice) {
      const businessId = (bridge ?? voice)![1]!;
      const bridgeId = bridge?.[2];
      if (!isUuid(businessId) || (bridgeId !== undefined && !isUuid(bridgeId)))
        return json(404, { error: 'not found' });
      if (request.method !== 'POST') return json(405, { error: 'POST only' });
      const route = voice ? voice[2]! : bridge![3]!;
      try {
        const fields = await twilioFields(businessId, request, url);
        if (fields instanceof Response) return fields;
        return await handleBridge(route, businessId, bridgeId ?? '', fields, url);
      } catch (error) {
        deps.onError?.(error, `twilio/${route}`);
        return TWIML_ROUTES.has(route) ? xml(HANGUP_TWIML) : json(500, { error: 'internal error' });
      }
    }
    const match =
      /^\/webhooks\/(twilio)\/([^/]+)\/(messages|message-status|voice-status|recording-status)$/.exec(
        url.pathname,
      ) ??
      /^\/webhooks\/(resend)\/([^/]+)\/(inbound-email)$/.exec(url.pathname) ??
      /^\/v1\/(forms)\/([^/]+)\/(enquiry)$/.exec(url.pathname);
    if (!match || !isUuid(match[2])) return json(404, { error: 'not found' });
    const [, provider, businessId, route] = match as unknown as [string, string, string, string];
    if (provider === 'forms' && request.method === 'OPTIONS' && deps.webBaseUrl)
      return new Response(null, { status: 204, headers: formCors });
    if (request.method !== 'POST') return json(405, { error: 'POST only' });
    try {
      if (provider === 'twilio') return await twilio(route as TwilioRoute, businessId, request, url);
      if (provider === 'resend') return await resendInboundEmail(businessId, request);
      return await formEnquiry(businessId, request);
    } catch (error) {
      // Nothing was recorded: every handler is one transaction. A 500 lets a provider that delivers
      // again do so. Twilio does not for a message, which is why a failed intake is kept instead.
      deps.onError?.(error, `${provider}/${route}`);
      return json(500, { error: 'internal error' });
    }
  };
}

const answer = (status: number, body: Record<string, string>) => Response.json(body, { status });

/**
 * Take one delivery from Clerk. With no signing secret configured it is refused (503) unread; one
 * that is unsigned, mis-signed or stale is refused (400). A verified delivery is acted on and
 * answered 200 with what it came to, including when it meant nothing here, so Clerk does not retry it.
 */
export async function handleClerkWebhook(
  auth: Pick<Auth, 'db' | 'clerkWebhookSigningSecret' | 'now'>,
  request: Request,
): Promise<Response> {
  if (request.method !== 'POST') return answer(405, { error: 'method_not_allowed' });
  if (!auth.clerkWebhookSigningSecret) return answer(503, { error: 'webhook_not_configured' });
  const now = auth.now?.() ?? new Date();
  let event;
  try {
    event = verifyClerkWebhook(
      {
        secret: auth.clerkWebhookSigningSecret,
        id: request.headers.get('svix-id'),
        timestamp: request.headers.get('svix-timestamp'),
        signature: request.headers.get('svix-signature'),
        body: await request.text(),
      },
      now,
    );
  } catch (thrown) {
    if (thrown instanceof ClerkWebhookNotConfiguredError)
      return answer(503, { error: 'webhook_not_configured' });
    if (thrown instanceof ClerkWebhookVerificationError) return answer(400, { error: 'invalid_signature' });
    throw thrown;
  }
  return answer(200, { outcome: await applyClerkWebhook(auth.db, event, now) });
}
