import { createHash } from 'node:crypto';
import { systemActor, type DocumentDurability } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type Database,
  type BusinessContext,
  type BusinessScope,
} from '@handy-os/db';
import { raiseCallToReconcile } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { callContentAllowed } from './call-content';
import { noteBridgeRecording, type BridgeDeps } from './call-bridge';
import type { RecordingStore } from './inbound';

/** The durable store a recording is copied into and verified from. */
export interface RecordingCopyStore extends RecordingStore {
  readonly durability: DocumentDurability;
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

export interface RecordingProvider {
  read(recordingId: string): Promise<{ bytes: Uint8Array; contentType: string }>;
}

/**
 * Credentials go only to the fixed Recordings API, never a callback-supplied URL.
 *
 * No `RequestedChannels`: Twilio then serves a two-party call's recording as it was made, a joined
 * call's two legs on their own channels and a voicemail (`<Record>`) on its one. Asking a
 * one-channel recording for two channels is a 400 Bad Request.
 */
export function createTwilioRecordingProvider(config: {
  accountSid: string;
  authToken: string;
  fetch?: typeof fetch;
}): RecordingProvider {
  return {
    async read(recordingId) {
      if (!/^RE[a-zA-Z0-9]+$/.test(recordingId)) throw new Error('invalid recording sid');
      const response = await (config.fetch ?? fetch)(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Recordings/${recordingId}.wav`,
        {
          headers: {
            authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
          },
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) throw new Error(`Twilio recording HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length) throw new Error('Twilio recording is empty');
      return { bytes, contentType: 'audio/wav' };
    },
  };
}

/** Who raises the card for a recording the queue gave up on. */
export const RECORDING_COPY_ACTOR = systemActor('recording-copy');
const actor = RECORDING_COPY_ACTOR;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Retryable copy, verified by reading back the bytes before the document claims durability. */
export async function storeCallRecording(
  db: Database,
  context: BusinessContext,
  documentId: string,
  deps: { store: RecordingCopyStore; provider: RecordingProvider; bridge: BridgeDeps },
): Promise<boolean> {
  const { documents, calls } = schema;
  const available = await withBusiness(db, context, async (scope) => {
    const [call] = await scope.tx
      .select()
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.recordingDocumentId, documentId)));
    if (!call || !(await callContentAllowed(scope, call))) return false;
    const [row] = await scope.tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.id, documentId),
          eq(documents.kind, 'call_recording'),
        ),
      )
      .for('update');
    const doc = row;
    if (!doc) throw new Error('recording document not found');
    if (doc.erasedAt) return false;
    if (doc.durability !== 'stored') {
      if (deps.store.durability !== 'stored') throw new Error('recordings require durable storage');
      const recordingId = doc.storageKey.split('/').at(-1)!;
      const audio = await deps.provider.read(recordingId);
      if (!audio.bytes.length) throw new Error('recording is empty');
      const key = doc.storageKey;
      await deps.store.put(key, audio.bytes, audio.contentType);
      const copied = await deps.store.get(key);
      if (!copied || hash(copied.bytes) !== hash(audio.bytes))
        throw new Error('recording copy verification failed');
      await scope.tx
        .update(documents)
        .set({ durability: 'stored', contentHash: hash(audio.bytes) })
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
      await appendEvent(scope, {
        type: 'document.stored',
        actor,
        subjectId: documentId,
        payload: { durability: 'stored' },
        idempotencyKey: `document.stored:${documentId}`,
      });
    }
    return true;
  });
  if (!available) return false;
  const call = await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.recordingDocumentId, documentId)));
    return row;
  });
  if (call) await noteBridgeRecording(db, context, call.providerCallId!, deps.bridge);
  return true;
}

/** A copy the queue has given up on: the call goes to the desk to reconcile. */
export async function escalateCallRecording(
  db: Database,
  context: BusinessContext,
  documentId: string,
): Promise<void> {
  await withBusiness(db, context, (scope) => escalateCallRecordingInScope(scope, documentId));
}

/** The queue's terminal recovery and settlement share this transaction. */
export async function escalateCallRecordingInScope(
  scope: BusinessScope,
  documentId: string,
): Promise<boolean> {
  const { calls, bridgeCalls, turns } = schema;
  const [bridge] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(
      and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.recordingDocumentId, documentId)),
    );
  const [call] = await scope.tx
    .select()
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.recordingDocumentId, documentId)));
  const [turn] = call?.turnId
    ? await scope.tx
        .select()
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, call.turnId)))
    : [];
  const jobId = bridge?.jobId ?? null;
  const conversationId = bridge?.conversationId ?? turn?.conversationId ?? null;
  if (!call || !(jobId || conversationId)) return false;
  await raiseCallToReconcile(scope, { callId: call.id, jobId, conversationId, by: actor });
  return true;
}
