/**
 * The job commands: progress, photos, completion, extra work. Each one is a POST under /v1.
 * A refusal is a status and a code. The words of a person's message stay off the error.
 */
import type { GateDeps } from '@handy-os/comms';
import {
  ExtraWorkAnswerRequest,
  ExtraWorkRequest,
  isUuid,
  JobCompleteRequest,
  JobPhotoRequest,
  JobProgressRequest,
} from '@handy-os/contracts';
import type { BusinessContext, Database } from '@handy-os/db';
import { PermissionDeniedError, type Principal } from '@handy-os/identity';
import {
  acceptExtraWork,
  completeJob,
  declineExtraWork,
  JobCommandError,
  proposeExtraWork,
  raiseExtraWorkBelowPaid,
  recordTaskPhoto,
  reportProgress,
  type ObjectStore,
} from '@handy-os/orchestration';
import { TotalBelowPaidError } from '@handy-os/money';
import { QuoteEditRejectedError, StaleQuoteVersionError } from '@handy-os/quoting';
import { ZodError } from 'zod';

const IMAGE_TYPE = /^image\/(jpeg|png|webp|gif)$/;

export interface CommandDeps {
  db: Database;
  notices?: GateDeps | null;
  photos: ObjectStore;
  /** The link sent for a quote link's token. Absent, extra work cannot be put to the customer. */
  quoteLinkUrl?: ((token: string) => string) | null;
}

/** A command the route can answer with, or null when the error is the server's to log. */
export function commandFailure(error: unknown): Response | null {
  if (error instanceof PermissionDeniedError) return Response.json({ error: 'forbidden' }, { status: 403 });
  if (error instanceof QuoteEditRejectedError) return Response.json({ error: 'rejected' }, { status: 422 });
  if (error instanceof StaleQuoteVersionError)
    return Response.json({ error: 'out_of_order' }, { status: 409 });
  if (error instanceof ZodError) return Response.json({ error: 'invalid' }, { status: 400 });
  if (error instanceof TotalBelowPaidError) return Response.json({ error: 'below_paid' }, { status: 409 });
  if (error instanceof JobCommandError) {
    if (error.code === 'not_found') return Response.json({ error: 'not_found' }, { status: 404 });
    if (error.code === 'not_ready')
      return Response.json({ error: 'not_ready', failures: error.failures }, { status: 422 });
    if (error.code === 'invalid') return Response.json({ error: 'invalid' }, { status: 400 });
    if (error.code === 'too_large') return Response.json({ error: 'too_large' }, { status: 413 });
    if (error.code === 'notices_not_configured')
      return Response.json({ error: 'notices_not_configured' }, { status: 503 });
    return Response.json({ error: error.code }, { status: 409 });
  }
  return null;
}

/** Image bytes from a request. A data-URL prefix is stripped. Empty or not an image is invalid. */
export function decodeImage(contentType: string, bytesBase64: string): Uint8Array {
  if (!IMAGE_TYPE.test(contentType)) throw new JobCommandError('invalid');
  const raw = bytesBase64.replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new JobCommandError('invalid');
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.byteLength === 0) throw new JobCommandError('invalid');
  if (bytes.byteLength > 8 * 1024 * 1024) throw new JobCommandError('too_large');
  return new Uint8Array(bytes);
}

async function body(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new JobCommandError('invalid');
  }
}

const jobOf = (jobId: string): string => {
  if (!isUuid(jobId)) throw new JobCommandError('not_found');
  return jobId;
};

export async function postProgress(deps: CommandDeps, principal: Principal, jobId: string, request: Request) {
  const parsed = JobProgressRequest.parse(await body(request));
  return reportProgress(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, step: parsed.step },
    deps.notices,
  );
}

export async function postPhoto(deps: CommandDeps, principal: Principal, jobId: string, request: Request) {
  const parsed = JobPhotoRequest.parse(await body(request));
  const bytes = decodeImage(parsed.contentType, parsed.bytesBase64);
  return recordTaskPhoto(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      taskId: parsed.taskId ?? null,
      phase: parsed.phase,
      contentType: parsed.contentType,
      bytes,
    },
    deps.photos,
  );
}

export async function postComplete(deps: CommandDeps, principal: Principal, jobId: string, request: Request) {
  const parsed = JobCompleteRequest.parse(await body(request));
  const signature = parsed.signature
    ? {
        contentType: parsed.signature.contentType,
        bytes: decodeImage(parsed.signature.contentType, parsed.signature.bytesBase64),
      }
    : null;
  return completeJob(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      verdict: parsed.verdict ?? null,
      reason: parsed.reason ?? null,
      signature,
      nothingToReport: parsed.nothingToReport,
      snags: parsed.snags ?? null,
      extras: parsed.extras ?? null,
      accessNotes: parsed.accessNotes ?? null,
    },
    deps.photos,
    deps.notices,
  );
}

export async function postExtraWork(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const parsed = ExtraWorkRequest.parse(await body(request));
  return proposeExtraWork(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      line: {
        title: parsed.title,
        category: parsed.category,
        minutes: parsed.minutes,
        ...(parsed.materials ? { materials: parsed.materials } : {}),
        ...(parsed.changes ? { changes: parsed.changes } : {}),
      },
    },
    deps.notices && deps.quoteLinkUrl ? { ...deps.notices, quoteLinkUrl: deps.quoteLinkUrl } : null,
  );
}

/** The proposal an answer names, when it names one. An empty body names none. */
async function answered(request: Request): Promise<{ extraWorkId?: string }> {
  const text = await request.text();
  if (!text.trim()) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new JobCommandError('invalid');
  }
  const { extraWorkId } = ExtraWorkAnswerRequest.parse(raw);
  return extraWorkId ? { extraWorkId } : {};
}

/**
 * Accept extra work, from the quote page or the desk. Refused below what the customer has paid, Ben
 * gets a card for it once the accept has rolled back, and the refusal stands.
 */
export async function acceptOrRaiseBelowPaid(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId?: string },
  notices?: GateDeps | null,
) {
  try {
    return await acceptExtraWork(db, context, input, notices);
  } catch (error) {
    if (error instanceof TotalBelowPaidError) await raiseExtraWorkBelowPaid(db, context, input, error);
    throw error;
  }
}

export async function postExtraAccept(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  return acceptOrRaiseBelowPaid(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, ...(await answered(request)) },
    deps.notices,
  );
}

export async function postExtraDecline(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  return declineExtraWork(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, ...(await answered(request)) },
    deps.notices,
  );
}
