import {
  loadCaseFile,
  saveCaseFile,
  recordRun,
  transcriptionCall,
  turnWords,
  type CaseFile,
} from '@handy-os/desk';
/** Customer files are copied only from recorded, authenticated inbound turns. */
import { createHash } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database, type BusinessContext } from '@handy-os/db';
import type { ObjectStore } from '@handy-os/money';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { loadCallSettings } from './call-settings';
import type { VoiceNoteTranscriber } from './providers/deepgram';

/**
 * The largest photo or video copied from a customer: WhatsApp's own cap on a file sent to a
 * business (100 MB), so every photo and video a customer can send is kept. A file the desk's model
 * cannot take whole is shrunk for reading, never refused here.
 */
export const MAX_CUSTOMER_MEDIA_BYTES = 100 * 1024 * 1024;

/** Document ids and unsupported attachment labels share the turn's existing media record. */
export function inboundDocumentIds(media: unknown): string[] {
  return Array.isArray(media) ? media.filter((item): item is string => typeof item === 'string') : [];
}

export function inboundUnopened(media: unknown): ('voice note' | 'document')[] {
  return Array.isArray(media)
    ? media.flatMap((item: unknown) => {
        if (!item || typeof item !== 'object' || !('unopened' in item)) return [];
        return item.unopened === 'voice note'
          ? ['voice note']
          : item.unopened === 'document'
            ? ['document']
            : [];
      })
    : [];
}

/** The PDFs on a turn's media record, by where the provider holds each: copied only when one is filed. */
export function inboundPdfs(media: unknown): string[] {
  return Array.isArray(media)
    ? media.flatMap((item: unknown) =>
        item &&
        typeof item === 'object' &&
        'unopened' in item &&
        item.unopened === 'document' &&
        'ref' in item &&
        typeof item.ref === 'string'
          ? [item.ref]
          : [],
      )
    : [];
}

export interface CustomerMediaProvider {
  read(ref: string): Promise<{ bytes: Uint8Array; contentType: string }>;
}

class CustomerMediaDownloadError extends Error {
  constructor(readonly status: number) {
    super(`customer media download failed (${status})`);
  }
}

/** Why a reader would not take a file, as a code safe to log beside the turn and document ids. */
type CustomerMediaRefusal =
  | 'unsupported_reference'
  | 'redirect_missing'
  | 'redirect_refused'
  | 'too_many_redirects'
  | 'too_large'
  | 'empty'
  | 'download_address_refused';

class CustomerMediaRefusedError extends Error {
  constructor(
    readonly reason: CustomerMediaRefusal,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Why a download failed, never a URL, a provider's words or a body. An HTTP failure's status is
 * logged beside it; a failure of fetch itself carries its cause's code, such as UND_ERR_SOCKET.
 */
function downloadFailureReason(error: unknown): string {
  if (error instanceof CustomerMediaRefusedError) return error.reason;
  if (error instanceof CustomerMediaDownloadError) return 'http_status';
  if (!(error instanceof Error)) return 'unexpected';
  if (error.name === 'TimeoutError') return 'timeout';
  if (error.name === 'AbortError') return 'aborted';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (error.name === 'TypeError' && error.message === 'fetch failed')
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? `network:${code}` : 'network';
  return 'unexpected';
}

async function boundedBody(response: Response): Promise<Uint8Array> {
  if (!response.body) throw new CustomerMediaRefusedError('empty', 'customer media empty');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // Refused on its declared size, the body is still cancelled below: left alone, its connection
    // stays open and goes on pulling the file.
    if (Number(response.headers.get('content-length')) > MAX_CUSTOMER_MEDIA_BYTES)
      throw new CustomerMediaRefusedError('too_large', 'customer media too large');
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > MAX_CUSTOMER_MEDIA_BYTES)
        throw new CustomerMediaRefusedError('too_large', 'customer media too large');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Never fetch a webhook URL. Credentials go only to the configured account's Twilio API. */
export function createTwilioCustomerMediaProvider(config: {
  accountSid: string;
  authToken: string;
  fetch?: typeof fetch;
}): CustomerMediaProvider {
  return {
    async read(ref) {
      const ids = /^twilio\/messages\/((?:SM|MM)[0-9a-fA-F]{32})\/media\/(ME[0-9a-fA-F]{32})$/.exec(ref);
      if (!ids)
        throw new CustomerMediaRefusedError('unsupported_reference', 'unsupported customer media reference');
      const fetcher = config.fetch ?? fetch;
      let url = new URL(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages/${ids[1]}/Media/${ids[2]}`,
      );
      const signal = AbortSignal.timeout(30_000);
      for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await fetcher(url, {
          headers:
            url.origin === 'https://api.twilio.com'
              ? {
                  authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`,
                }
              : {},
          redirect: 'manual',
          signal,
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          if (!location)
            throw new CustomerMediaRefusedError('redirect_missing', 'customer media redirect missing');
          const next = new URL(location, url);
          if (
            next.protocol !== 'https:' ||
            next.username ||
            next.password ||
            next.port ||
            !['twilio.com', 'twiliocdn.com', 'amazonaws.com'].some(
              (host) => next.hostname === host || next.hostname.endsWith(`.${host}`),
            )
          )
            throw new CustomerMediaRefusedError('redirect_refused', 'customer media redirect refused');
          await response.body?.cancel();
          url = next;
          continue;
        }
        if (!response.ok) throw new CustomerMediaDownloadError(response.status);
        return {
          bytes: await boundedBody(response),
          contentType: (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(),
        };
      }
      throw new CustomerMediaRefusedError('too_many_redirects', 'too many customer media redirects');
    },
  };
}

const RESEND_ATTACHMENT_REF = /^resend\/emails\/([0-9a-zA-Z_-]{1,128})\/attachments\/([0-9a-zA-Z_-]{1,128})$/;

/**
 * Resend's inbound attachment API: GET /emails/receiving/{email_id}/attachments/{id} answers with the
 * attachment's `content_type`, `size` and a short-lived `download_url`. The URL is fetched without
 * credentials, over https only, and never followed through a redirect.
 */
export function createResendCustomerMediaProvider(config: {
  apiKey: string;
  fetch?: typeof fetch;
  apiUrl?: string;
}): CustomerMediaProvider {
  const base = (config.apiUrl ?? 'https://api.resend.com').replace(/\/$/, '');
  return {
    async read(ref) {
      const ids = RESEND_ATTACHMENT_REF.exec(ref);
      if (!ids)
        throw new CustomerMediaRefusedError('unsupported_reference', 'unsupported customer media reference');
      const fetcher = config.fetch ?? fetch;
      const signal = AbortSignal.timeout(30_000);
      const described = await fetcher(
        `${base}/emails/receiving/${encodeURIComponent(ids[1]!)}/attachments/${encodeURIComponent(ids[2]!)}`,
        { headers: { authorization: `Bearer ${config.apiKey}`, accept: 'application/json' }, signal },
      );
      if (!described.ok) throw new CustomerMediaDownloadError(described.status);
      const attachment = (await described.json()) as {
        content_type?: string | null;
        size?: number | null;
        download_url?: string | null;
      };
      if (typeof attachment.size === 'number' && attachment.size > MAX_CUSTOMER_MEDIA_BYTES)
        throw new CustomerMediaRefusedError('too_large', 'customer media too large');
      const url = new URL(attachment.download_url ?? 'about:blank');
      if (url.protocol !== 'https:' || url.username || url.password || url.port)
        throw new CustomerMediaRefusedError(
          'download_address_refused',
          'customer media download address refused',
        );
      const response = await fetcher(url, { redirect: 'manual', signal });
      if (!response.ok) throw new CustomerMediaDownloadError(response.status);
      return {
        bytes: await boundedBody(response),
        contentType: (attachment.content_type || response.headers.get('content-type') || '')
          .split(';')[0]!
          .trim()
          .toLowerCase(),
      };
    },
  };
}

/** One provider for every channel: the pointer's prefix says whose API holds the file. */
export function createCustomerMediaProvider(providers: {
  twilio: CustomerMediaProvider;
  resend: CustomerMediaProvider;
}): CustomerMediaProvider {
  return {
    read: (ref) => (ref.startsWith('resend/') ? providers.resend : providers.twilio).read(ref),
  };
}

/** Type and signature must agree; never derive dimensions or a diagnosis from file metadata. */
export function validCustomerMedia(
  kind: string,
  object: { bytes: Uint8Array; contentType: string },
): boolean {
  const { bytes, contentType } = object;
  // A view of the bytes, not a copy: a file can be 100 MB.
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!bytes.length || bytes.length > MAX_CUSTOMER_MEDIA_BYTES) return false;
  if (kind === 'customer_photo') {
    switch (contentType) {
      case 'image/jpeg':
        return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
      case 'image/png':
        return b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      case 'image/gif':
        return ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'));
      case 'image/webp':
        return (
          b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP'
        );
    }
  }
  if (kind === 'pdf')
    return contentType === 'application/pdf' && b.subarray(0, 5).toString('ascii') === '%PDF-';
  if (kind === 'customer_video') {
    if (contentType === 'video/mp4' || contentType === 'video/quicktime')
      return b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp';
    if (contentType === 'video/webm') return b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  }
  return false;
}

export interface CustomerMediaDeps {
  store: ObjectStore;
  provider: CustomerMediaProvider;
  /**
   * Only ids, the failed stage and, for a download, its status or safe reason: never provider URLs,
   * credentials or response bodies.
   */
  onFailure?: (about: {
    turnId: string;
    documentId: string;
    stage: 'storage' | 'download' | 'validation' | 'put' | 'verification';
    status?: number;
    reason?: string;
  }) => void;
}

/** A failed copy remains an unreadable provider pointer; intake supplies the honest fallback. */
export async function storeCustomerTurnMedia(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: CustomerMediaDeps,
): Promise<void> {
  const { documents, turns } = schema;
  const rows = await withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select()
      .from(turns)
      .where(
        and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), eq(turns.direction, 'inbound')),
      );
    const ids = inboundDocumentIds(turn?.media);
    return ids.length
      ? scope.tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.businessId, scope.businessId),
              inArray(documents.id, ids),
              inArray(documents.kind, ['customer_photo', 'customer_video']),
            ),
          )
      : [];
  });
  for (const doc of rows) {
    await withBusiness(db, context, async (scope) => {
      const [current] = await scope.tx
        .select()
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, doc.id)))
        .for('update');
      if (!current || current.erasedAt || !current.storageKey.startsWith('provider/')) return;
      const sourceKey = current.storageKey;
      let contentHash: string;
      let storageKey: string;
      let stage: 'storage' | 'download' | 'validation' | 'put' | 'verification' = 'storage';
      try {
        if (deps.store.durability !== 'stored') throw new Error('customer files require durable storage');
        stage = 'download';
        const object = await deps.provider.read(sourceKey.slice('provider/'.length));
        stage = 'validation';
        if (!validCustomerMedia(doc.kind, object)) throw new Error('customer media validation failed');
        contentHash = createHash('sha256').update(object.bytes).digest('hex');
        storageKey = `${context.businessId}/customer-media/${doc.id}`;
        stage = 'put';
        await deps.store.put(storageKey, object.bytes, object.contentType);
        stage = 'verification';
        const copied = await deps.store.get(storageKey);
        if (
          !copied ||
          copied.contentType !== object.contentType ||
          createHash('sha256').update(copied.bytes).digest('hex') !== contentHash
        )
          throw new Error('customer media copy verification failed');
      } catch (error) {
        // Provider and storage failures are represented by an unreadable document at intake.
        deps.onFailure?.({
          turnId,
          documentId: doc.id,
          stage,
          ...(error instanceof CustomerMediaDownloadError ? { status: error.status } : {}),
          ...(stage === 'download' ? { reason: downloadFailureReason(error) } : {}),
        });
        return;
      }
      // Database errors propagate to the queue; a failed commit must be retried.
      const [updated] = await scope.tx
        .update(documents)
        .set({ storageKey, contentHash, durability: 'stored' })
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.id, doc.id),
            eq(documents.storageKey, doc.storageKey),
          ),
        )
        .returning({ id: documents.id });
      if (!updated) return;
      await appendEvent(scope, {
        type: 'document.stored',
        actor: systemActor('customer-media'),
        subjectId: doc.id,
        payload: { durability: 'stored' },
        idempotencyKey: `document.stored:${doc.id}`,
        ...(doc.jobId ? { jobId: doc.jobId } : {}),
      });
    });
  }
}

// ---------------------------------------------------------------- voice notes

/** A voice note the worker transcribed: its words are the turn's, and what it billed is kept to meter on the turn. */
export interface TranscribedVoiceNote {
  voiceNote: 'transcribed';
  ref: string;
  contentType: string;
  /** Seconds of audio the transcriber billed. */
  seconds: number;
  model: string;
  durationMs: number;
}

/** The voice notes on a turn's media record that were transcribed; an untranscribed one is still `unopened`. */
export function inboundVoiceNotes(media: unknown): TranscribedVoiceNote[] {
  return Array.isArray(media)
    ? media.filter(
        (item: unknown): item is TranscribedVoiceNote =>
          !!item &&
          typeof item === 'object' &&
          'voiceNote' in item &&
          item.voiceNote === 'transcribed' &&
          'ref' in item &&
          typeof item.ref === 'string',
      )
    : [];
}

/** A voice note still waiting for its words, with the provider's pointer to its audio. */
function pendingVoiceNotes(media: unknown): { ref: string; contentType: string }[] {
  return Array.isArray(media)
    ? media.flatMap((item: unknown) =>
        item &&
        typeof item === 'object' &&
        'unopened' in item &&
        item.unopened === 'voice note' &&
        !('voiceNote' in item) &&
        'ref' in item &&
        typeof item.ref === 'string'
          ? [
              {
                ref: item.ref,
                contentType:
                  'contentType' in item && typeof item.contentType === 'string'
                    ? item.contentType
                    : 'audio/ogg',
              },
            ]
          : [],
      )
    : [];
}

export function meterVoiceNotes(file: CaseFile, row: typeof schema.turns.$inferSelect): void {
  const notes = inboundVoiceNotes(row.media);
  const runId = `voice-note:${row.id}`;
  if (!notes.length || file.runs?.some((run) => run.runId === runId)) return;
  const kept = recordRun(
    file,
    {
      runId,
      turnId: row.id,
      kind: 'voice_note',
      decision: null,
      calls: notes.map((note) => transcriptionCall(note.model, note.seconds, note.durationMs)),
    },
    { now: () => row.occurredAt },
  );
  if (!kept.ok) throw new Error(`turn ${row.id}'s voice notes could not be metered: ${kept.reason}`);
}

export interface VoiceNoteDeps {
  provider: CustomerMediaProvider;
  /** The model layer's transcribe route (ruling 206). */
  transcribe: VoiceNoteTranscriber;
  /** Only ids, the failed stage and a safe reason: never the audio, the words, provider URLs or credentials. */
  onFailure?: (about: {
    turnId: string;
    stage: 'download' | 'transcription';
    status?: number;
    reason?: string;
  }) => void;
}

/**
 * Transcribe each voice note on an inbound turn and make its words the turn's text, so the router,
 * the lead agent and the brief read it like a typed message. The audio is read from the provider,
 * sent to the transcriber and dropped: it is never stored here, so no audio outlives the provider's
 * own copy, and the words are kept as the turn's like any other message (`conversation` retention).
 * A note that cannot be read or transcribed stays unopened, and the desk asks for it typed
 * (`voice_note_unavailable`). Returns how many notes were transcribed.
 */
export async function transcribeCustomerVoiceNotes(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: VoiceNoteDeps,
): Promise<number> {
  const { turns } = schema;
  const pending = await withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select({ media: turns.media, redactedAt: turns.redactedAt })
      .from(turns)
      .where(
        and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), eq(turns.direction, 'inbound')),
      );
    if (!turn || turn.redactedAt) return null;
    const notes = pendingVoiceNotes(turn.media);
    return notes.length ? { notes, keyterms: (await loadCallSettings(scope)).keyterms } : null;
  });
  if (!pending) return 0;
  const heard: TranscribedVoiceNote[] = [];
  const failed: { ref: string; contentType: string; voiceNote: 'failed'; unopened: 'voice note' }[] = [];
  const words = new Map<string, string>();
  for (const note of pending.notes) {
    let audio: { bytes: Uint8Array; contentType: string };
    try {
      audio = await deps.provider.read(note.ref);
    } catch (error) {
      failed.push({ ...note, voiceNote: 'failed', unopened: 'voice note' });
      deps.onFailure?.({
        turnId,
        stage: 'download',
        ...(error instanceof CustomerMediaDownloadError ? { status: error.status } : {}),
      });
      continue;
    }
    const mime = /^audio\//i.test(audio.contentType) ? audio.contentType : note.contentType;
    let result: Awaited<ReturnType<VoiceNoteTranscriber>>;
    try {
      result = await deps.transcribe({ bytes: audio.bytes, mime, keyterms: pending.keyterms });
    } catch {
      failed.push({ ...note, voiceNote: 'failed', unopened: 'voice note' });
      deps.onFailure?.({ turnId, stage: 'transcription' });
      continue;
    }
    if (!result.ok) {
      failed.push({ ...note, voiceNote: 'failed', unopened: 'voice note' });
      deps.onFailure?.({ turnId, stage: 'transcription', reason: result.reason });
      continue;
    }
    words.set(note.ref, result.text);
    heard.push({
      voiceNote: 'transcribed',
      ref: note.ref,
      contentType: mime,
      seconds: result.seconds,
      model: result.model,
      durationMs: result.durationMs,
    });
  }
  if (!heard.length && !failed.length) return 0;
  return withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select()
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)))
      .for('update');
    if (!turn || turn.redactedAt || !Array.isArray(turn.media)) return 0;
    // Only notes still unopened are replaced, so a retry after a commit adds nothing twice.
    const still = new Set(pendingVoiceNotes(turn.media).map((note) => note.ref));
    const done = heard.filter((note) => still.has(note.ref));
    const unavailable = failed.filter((note) => still.has(note.ref));
    if (!done.length && !unavailable.length) return 0;
    const byRef = new Map<string, TranscribedVoiceNote | (typeof failed)[number]>(
      [...done, ...unavailable].map((note) => [note.ref, note]),
    );
    const media = (turn.media as unknown[]).map((item) => {
      const [note] = pendingVoiceNotes([item]);
      return (note && byRef.get(note.ref)) ?? item;
    });
    const body = done.length
      ? [turn.body.trim(), ...done.map((note) => words.get(note.ref)!)].filter(Boolean).join('\n')
      : turn.body;
    await scope.tx
      .update(turns)
      .set({ body, media })
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (done.length)
      await appendEvent(scope, {
        type: 'turn.voice_note_transcribed',
        actor: systemActor('voice-notes'),
        subjectId: turnId,
        payload: { notes: done.length },
        idempotencyKey: `turn.voice_note_transcribed:${turnId}:${createHash('sha256')
          .update(done.map((note) => note.ref).join('\n'))
          .digest('hex')
          .slice(0, 16)}`,
        channel: turn.channel,
        ...(turn.jobId ? { jobId: turn.jobId } : {}),
      });
    if (done.length) {
      const files = await scope.tx
        .select({ id: schema.caseFiles.id })
        .from(schema.caseFiles)
        .where(
          and(
            eq(schema.caseFiles.businessId, scope.businessId),
            sql`exists (select 1 from jsonb_array_elements(${schema.caseFiles.record}->'turns') as saved_turn where saved_turn->>'id' = ${turnId})`,
          ),
        );
      for (const file of files) {
        const held = await loadCaseFile(scope, file.id);
        if (!held) continue;
        const saved = held.file.turns.find((entry) => entry.id === turnId);
        if (!saved) continue;
        saved.body = turnWords({ ...turn, body });
        saved.unopened = inboundUnopened(media);
        saved.voiceNotes = inboundVoiceNotes(media).length;
        meterVoiceNotes(held.file, { ...turn, body, media });
        await saveCaseFile(scope, held, { by: systemActor('voice-notes') });
      }
    }
    if (unavailable.length)
      await appendEvent(scope, {
        type: 'turn.voice_note_failed',
        actor: systemActor('voice-notes'),
        subjectId: turnId,
        payload: { notes: unavailable.length },
        idempotencyKey: `turn.voice_note_failed:${turnId}:${createHash('sha256')
          .update(unavailable.map((note) => note.ref).join('\n'))
          .digest('hex')
          .slice(0, 16)}`,
        channel: turn.channel,
        ...(turn.jobId ? { jobId: turn.jobId } : {}),
      });
    return done.length;
  });
}
