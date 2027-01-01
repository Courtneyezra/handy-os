/**
 * The job commands: progress, file upload, completion, extra work. Each one is a POST under /v1.
 * A refusal is a status and a code. The words of a person's message stay off the error.
 */
import type { GateDeps } from '@handy-os/comms';
import {
  ExtraWorkNotRightRequest,
  ExtraWorkSendRequest,
  ExtraWorkAnswerRequest,
  ExtraWorkRepliesRequest,
  ExtraWorkRequest,
  SiteQuoteRequest,
  isUuid,
  JobCompleteRequest,
  JobFileStoredRequest,
  JobFileUploadRequest,
  JobProgressRequest,
  RunningLateRequest,
} from '@handy-os/contracts';
import type { BusinessContext, Database } from '@handy-os/db';
import { PermissionDeniedError, type Principal } from '@handy-os/identity';
import { type InvoicePdfDelivery, type PaymentProvider, TotalBelowPaidError } from '@handy-os/money';
import {
  answerFoundQuestions,
  correctFoundWork,
  openSiteQuote,
  reportFoundWork,
  reportSiteQuote,
  sendFoundWork,
  acceptExtraWork,
  completeJob,
  confirmJobFile,
  declineExtraWork,
  JobCommandError,
  prepareJobFile,
  raiseExtraWorkBelowPaid,
  reportProgress,
  reportRunningLate,
  requireJobFileLead,
  type ObjectStore,
} from '@handy-os/orchestration';
import { QuoteEditRejectedError, StaleQuoteScopeError, StaleQuoteVersionError } from '@handy-os/quoting';
import { ZodError } from 'zod';
import { absoluteObjectUrl } from './object-url';

export interface CommandDeps {
  db: Database;
  notices?: GateDeps | null;
  photos: ObjectStore;
  balance?: { provider: PaymentProvider; pdf: InvoicePdfDelivery; now?: () => Date } | null;
  /** The link sent for a quote link's token. Absent, extra work cannot be put to the customer. */
  quoteLinkUrl?: ((token: string) => string) | null;
}

/** A command the route can answer with, or null when the error is the server's to log. */
export function commandFailure(error: unknown): Response | null {
  if (error instanceof PermissionDeniedError) return Response.json({ error: 'forbidden' }, { status: 403 });
  if (error instanceof QuoteEditRejectedError) return Response.json({ error: 'rejected' }, { status: 422 });
  if (error instanceof StaleQuoteVersionError || error instanceof StaleQuoteScopeError)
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

export async function postRunningLate(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const parsed = RunningLateRequest.parse(await body(request));
  // The worker sends the words; a service with no messaging set up must not say anyone is being told.
  if (!deps.notices) throw new JobCommandError('notices_not_configured');
  return reportRunningLate(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, minutes: parsed.minutes },
    deps.notices.now?.(),
  );
}

/** The assignee is checked before the body, so a handyman who does not lead the job cannot probe it. */
export async function postJobFile(deps: CommandDeps, principal: Principal, jobId: string, request: Request) {
  await requireJobFileLead(deps.db, principal, jobOf(jobId), principal.partyId, true);
  const parsed = JobFileUploadRequest.parse(await body(request));
  const prepared = await prepareJobFile(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      kind: parsed.kind,
      taskId: parsed.taskId ?? null,
      contentType: parsed.contentType,
      byteLength: parsed.byteLength,
      sha256: parsed.sha256,
    },
    deps.photos,
  );
  if ('durability' in prepared)
    return { ...prepared, url: prepared.url ? absoluteObjectUrl(request.url, prepared.url) : null };
  return {
    documentId: prepared.documentId,
    uploadUrl: absoluteObjectUrl(request.url, prepared.url),
    headers: prepared.headers,
  };
}

export async function postJobFileStored(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  documentId: string,
  request: Request,
) {
  await requireJobFileLead(deps.db, principal, jobOf(jobId), principal.partyId, true);
  const text = await request.text();
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw new JobCommandError('invalid');
    }
  }
  JobFileStoredRequest.parse(raw);
  const stored = await confirmJobFile(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, documentId },
    deps.photos,
  );
  return {
    ...stored,
    url: stored.url ? absoluteObjectUrl(request.url, stored.url) : null,
  };
}

export async function postComplete(deps: CommandDeps, principal: Principal, jobId: string, request: Request) {
  const parsed = JobCompleteRequest.parse(await body(request));
  const signature = parsed.signatureDocumentId ? { documentId: parsed.signatureDocumentId } : null;
  if (!deps.notices) throw new JobCommandError('notices_not_configured');
  const completed = await completeJob(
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
  return completed;
}

/** The handyman describes work he found. Handy is asked for its price from the queue. */
export async function postExtraWork(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const parsed = ExtraWorkRequest.parse(await body(request));
  return reportFoundWork(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      ...(parsed.videoId ? { videoId: parsed.videoId } : {}),
      ...(parsed.voiceId ? { voiceId: parsed.voiceId, voiceSeconds: parsed.voiceSeconds! } : {}),
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.photoIds ? { photoIds: parsed.photoIds } : {}),
    },
    deps.notices?.now?.() ?? new Date(),
  );
}

/** HandyCam's New quote: a new job for the customer of this job of his, ready for his recording. */
export async function postSiteQuoteStart(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  _request: Request,
) {
  return openSiteQuote(
    deps.db,
    principal,
    { fromJobId: jobOf(jobId), byPartyId: principal.partyId },
    deps.notices?.now?.() ?? new Date(),
  );
}

/** He sends the recording of a quote he is making on site; Handy is asked to price it from the queue. */
export async function postSiteQuote(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const parsed = SiteQuoteRequest.parse(await body(request));
  return reportSiteQuote(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      videoId: parsed.videoId,
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.photoIds ? { photoIds: parsed.photoIds } : {}),
    },
    deps.notices?.now?.() ?? new Date(),
  );
}

/** The handyman answers what Handy asked about the work, and the price is asked for. */
export async function postExtraReplies(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const { extraWorkId, answers } = ExtraWorkRepliesRequest.parse(await body(request));
  return answerFoundQuestions(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, extraWorkId, answers },
    deps.notices?.now?.() ?? new Date(),
  );
}

export async function postExtraSend(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const { extraWorkId } = ExtraWorkSendRequest.parse(await body(request));
  return sendFoundWork(
    deps.db,
    principal,
    { jobId: jobOf(jobId), byPartyId: principal.partyId, extraWorkId },
    deps.notices && deps.quoteLinkUrl ? { ...deps.notices, quoteLinkUrl: deps.quoteLinkUrl } : null,
  );
}

export async function postExtraNotRight(
  deps: CommandDeps,
  principal: Principal,
  jobId: string,
  request: Request,
) {
  const parsed = ExtraWorkNotRightRequest.parse(await body(request));
  return correctFoundWork(
    deps.db,
    principal,
    {
      jobId: jobOf(jobId),
      byPartyId: principal.partyId,
      extraWorkId: parsed.extraWorkId,
      ...(parsed.videoId ? { videoId: parsed.videoId } : {}),
      ...(parsed.voiceId ? { voiceId: parsed.voiceId, voiceSeconds: parsed.voiceSeconds! } : {}),
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.photoIds ? { photoIds: parsed.photoIds } : {}),
    },
    deps.notices?.now?.() ?? new Date(),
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
  input: Parameters<typeof acceptExtraWork>[2],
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
