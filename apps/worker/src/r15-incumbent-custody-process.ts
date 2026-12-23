import { appendFileSync } from 'node:fs';
import { createFakePushProvider } from '@handy-os/comms/testing';
import { openDatabase } from '@handy-os/db/production';
import { authenticate, createStubAuthProvider } from '@handy-os/identity';
import { createWorker, STANDING_PRIMARY_JOB } from './queue';
import { readIncumbentObligations } from './r15-incumbent';
import { acceptIncumbentDuty } from './r15-incumbent-custody';
import {
  acknowledgeRecovery,
  claimPreparedBackup,
  dispatchPreparedBackup,
  dispatchStandingBackup,
  prepareBackup,
  recoverOwnerWake,
} from './r15-incumbent-recovery';
import { runStandingPrimary } from './r15-incumbent-standing-alert';
import { checkVerification, reviewNoVisitEvidence, takeOverVerification } from './r15-incumbent-verification';
import { openIncumbentWatch } from './r15-incumbent-watch';
import {
  emitStandingWake,
  receiveStandingClose,
  recordStandingSource,
  type StandingClose,
  type StandingSource,
} from './r15-incumbent-standing-source';
import { captureIncumbentMessages, type WireEntry } from './r15-incumbent-wire';

type Session = { credential: string; subject: string; expiresAt: string };
export type CustodyProbeRequest = {
  requestId: number;
  url: string;
  businessId: string;
  at: string;
} & (
  | {
      kind: 'work';
      drain?: boolean;
      keepRunning?: boolean;
      captureWire?: boolean;
      failBeforeModelReplyJournal?: string;
    }
  | { kind: 'read'; session: Session }
  | {
      kind: 'observe';
      session: Session;
      reportId: string;
      proposal?: Omit<NonNullable<Parameters<typeof prepareBackup>[1]>, 'recheckAt'> & { recheckAt: string };
      journal: string;
      standingWire?: true;
      cut?: 'prepared' | 'claimed';
    }
  | {
      kind: 'watchOwner';
      session: Session;
      reportId: string;
      store: string;
      clock?: 'verification';
    }
  | { kind: 'watchState'; reportId: string; store: string }
  | { kind: 'scanWake'; session: Session; reportId: string; key: string }
  | { kind: 'ackRecovery'; session: Session; reportId: string; expectedRevision: number; claimId: string }
  | { kind: 'accept'; session: Session; duty: Parameters<typeof acceptIncumbentDuty>[3] }
  | {
      kind: 'checkVerification';
      session: Session;
      reportId: string;
      check: Parameters<typeof checkVerification>[1];
    }
  | {
      kind: 'takeOverVerification';
      session: Session;
      reportId: string;
      takeover: Parameters<typeof takeOverVerification>[1];
    }
  | {
      kind: 'reviewNoVisit';
      session: Session;
      reportId: string;
      review: Parameters<typeof reviewNoVisitEvidence>[1];
    }
  | { kind: 'recordStandingSource'; session: Session; source: StandingSource }
  | { kind: 'receiveStandingClose'; session: Session; close: StandingClose }
  | { kind: 'emitWake'; session: Session; source: Parameters<typeof emitStandingWake>[1]; hold?: true }
  | { kind: 'primaryPass'; suppress: boolean; journal: string }
);

type Wake = Extract<CustodyProbeRequest, { kind: 'emitWake' }>;
let pendingWake: Wake | undefined;
const pushRoutes = new Map<string, ReturnType<typeof createFakePushProvider>>();
function inertPush(journal: string, at: string, lane: 'primary' | 'backup', suppress = false) {
  const userKey = lane === 'primary' ? 'p'.repeat(30) : 'b'.repeat(30);
  const mapKey = `${lane}:${journal}`;
  let fake = pushRoutes.get(mapKey);
  if (!fake) {
    fake = createFakePushProvider();
    pushRoutes.set(mapKey, fake);
  }
  if (suppress) fake.failFor(userKey);
  const { sendPush } = fake;
  return async (request: { key: string; destination: string }) => {
    const push = { userKey, title: 'Standing duty', body: 'Review the open duty.', urgent: true };
    const record = (event: object) => appendFileSync(journal, `${JSON.stringify(event)}\n`);
    const context = { at, pid: process.pid, lane, request, push };
    record({ ...context, event: 'submitted' });
    let receipt;
    try {
      receipt = await sendPush(push);
    } catch (error) {
      record({ ...context, event: 'refused', error: String(error), applications: fake.sent.length });
      throw error;
    }
    record({
      ...context,
      event: 'applied',
      receipt,
      application: fake.sent.at(-1),
      applications: fake.sent.length,
    });
    return receipt;
  };
}

async function run(input: CustodyProbeRequest) {
  if (input.kind === 'watchState') {
    const watch = openIncumbentWatch(input.store);
    try {
      return watch.read(input.businessId, input.reportId);
    } finally {
      watch.close();
    }
  }
  const endpoint = new URL(input.url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port)
    throw new Error('the probe requires disposable loopback Postgres');
  const { db, close } = openDatabase(input.url);
  const { businessId } = input;
  const at = new Date(input.at);
  let keptRunning = false;
  try {
    if (input.kind === 'primaryPass') {
      const deliver = inertPush(input.journal, input.at, 'primary', input.suppress);
      return await createWorker({
        db,
        clock: () => at,
        offlineOnly: STANDING_PRIMARY_JOB,
        handlers: {
          [STANDING_PRIMARY_JOB]: (work, now) =>
            runStandingPrimary(db, work, now, ({ key }) => deliver({ key, destination: 'primary-alert' })),
        },
      }).runDue();
    }
    if (input.kind === 'work') {
      const [{ FakeModelClient }, { startDeskLoop }, { PRODUCTION_DESK_FLAGS, workDeskQueue }] =
        await Promise.all([
          import('@handy-os/agents/testing'),
          import('./desk-loop'),
          import('./desk-worker'),
        ]);
      const wire: WireEntry[] = [];
      const failureJournal = input.failBeforeModelReplyJournal;
      const providers = captureIncumbentMessages(`probe-${process.pid}-`, (entry) => {
        wire.push(entry);
        if (failureJournal)
          appendFileSync(failureJournal, `${JSON.stringify({ pid: process.pid, entry })}\n`);
      });
      const client = new FakeModelClient(
        failureJournal
          ? {
              router: () => {
                // Exiting here bypasses the Desk's failure handler and leaves the started lease to expire.
                appendFileSync(
                  failureJournal,
                  `${JSON.stringify({ checkpoint: 'worker_exits_inside_model', pid: process.pid, at })}\n`,
                );
                process.exit(86);
              },
            }
          : {},
      );
      let loop: ReturnType<typeof startDeskLoop> | undefined;
      try {
        const pass = await new Promise<Awaited<ReturnType<typeof workDeskQueue>>>((resolve, reject) => {
          loop = startDeskLoop(async (draining) => {
            await workDeskQueue(
              db,
              { businessId },
              {
                ...PRODUCTION_DESK_FLAGS,
                providers,
                desk: { client },
                now: () => at,
                quietMs: 0,
                draining: () => input.drain === true || draining(),
              },
            ).then(resolve, reject);
          }, 1);
        });
        if (input.keepRunning) {
          keptRunning = true;
          const stop = async () => {
            try {
              await loop?.stop();
            } finally {
              await close();
            }
          };
          process.once('disconnect', () => {
            void stop().catch((error: unknown) => {
              process.exitCode = 1;
              console.error(error instanceof Error ? error.name : 'WorkerStopError');
            });
          });
        }
        return {
          pass,
          outbound: providers.messaging.sent.length + providers.email.sent.length,
          modelCalls: client.calls.length,
          ...(input.captureWire ? { wire } : {}),
        };
      } finally {
        if (!keptRunning) await loop?.stop();
      }
    }
    const { credential, subject, expiresAt } = input.session;
    const provider = createStubAuthProvider({
      [credential]: { provider: 'clerk', subject, expiresAt: new Date(expiresAt) },
    });
    const authenticateSession = () => authenticate(db, provider, { credential, businessId }, at);
    if (input.kind === 'watchOwner') {
      const watch = openIncumbentWatch(input.store);
      try {
        return await watch.sample(businessId, input.reportId, input.at, async () => {
          const principal = await authenticateSession();
          if (!principal) return null;
          const view = await readIncumbentObligations(db, principal, principal.partyId, at);
          const duty = view?.urgent.find((row) => row.reportId === input.reportId);
          if (!duty) return null;
          return { due: input.clock === 'verification' ? duty.nextDueAt : duty.recoveryNextAt };
        });
      } finally {
        watch.close();
      }
    }
    const principal = await authenticateSession();
    if (!principal) return input.kind === 'read' ? null : 'forbidden';
    if (input.kind === 'read') return await readIncumbentObligations(db, principal, principal.partyId, at);
    if (input.kind === 'recordStandingSource')
      return await recordStandingSource({ db, principal, at }, input.source);
    if (input.kind === 'emitWake') {
      if (input.hold) {
        if (pendingWake) throw new Error('one wake at a time');
        pendingWake = { ...input, hold: undefined };
        return 'held_before_emitter';
      }
      const wake = pendingWake ?? input;
      if (
        wake.source.qualificationId !== input.source.qualificationId ||
        wake.session.subject !== input.session.subject
      )
        return 'unverified_source';
      pendingWake = undefined;
      return await emitStandingWake({ db, principal, at }, wake.source);
    }
    if (input.kind === 'receiveStandingClose')
      return await receiveStandingClose({ db, principal, at }, input.close);
    if (
      input.kind === 'checkVerification' ||
      input.kind === 'takeOverVerification' ||
      input.kind === 'reviewNoVisit'
    ) {
      const access = { db, business: principal, readerId: principal.partyId, reportId: input.reportId, at };
      if (input.kind === 'checkVerification') return await checkVerification(access, input.check);
      if (input.kind === 'takeOverVerification') return await takeOverVerification(access, input.takeover);
      return await reviewNoVisitEvidence(access, input.review);
    }
    if (input.kind === 'observe' || input.kind === 'ackRecovery' || input.kind === 'scanWake') {
      const access = { db, business: principal, readerId: principal.partyId, reportId: input.reportId, at };
      if (input.kind === 'ackRecovery') return await acknowledgeRecovery(access, input);
      if (input.kind === 'scanWake') return await recoverOwnerWake(access, input.key);
      const newlyPrepared = await prepareBackup(
        access,
        input.proposal && {
          ...input.proposal,
          recheckAt: new Date(input.proposal.recheckAt),
        },
      );
      if (input.cut === 'prepared') return { newlyPrepared, claim: null };
      if (input.cut === 'claimed') return { newlyPrepared, claim: await claimPreparedBackup(access) };
      if (input.standingWire)
        return {
          newlyPrepared,
          claim: await dispatchStandingBackup(access, inertPush(input.journal, input.at, 'backup')),
        };
      const claim = await dispatchPreparedBackup(access, async (request) => {
        const record = (event: object) => appendFileSync(input.journal, `${JSON.stringify(event)}\n`);
        const context = { at: input.at, pid: process.pid, request };
        record({ ...context, event: 'submitted' });
        const receipt = { id: `fake-backup:${request.key}` };
        record({ ...context, event: 'applied', receipt });
        return receipt;
      });
      return { newlyPrepared, claim };
    }
    return await acceptIncumbentDuty(db, principal, principal.partyId, input.duty, at);
  } finally {
    if (!keptRunning) await close();
  }
}

process.on('message', (input: CustodyProbeRequest) => {
  void run(input).then(
    (result) => process.send?.({ requestId: input.requestId, result }),
    (error: unknown) =>
      process.send?.({
        requestId: input.requestId,
        error: error instanceof Error ? error.message : String(error),
      }),
  );
});
process.send?.({ requestId: 0, result: process.pid });
