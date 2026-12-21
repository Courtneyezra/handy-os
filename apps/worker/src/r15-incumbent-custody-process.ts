import { appendFileSync } from 'node:fs';
import { openDatabase } from '@handy-os/db/production';
import { authenticate, createStubAuthProvider } from '@handy-os/identity';
import { readIncumbentObligations } from './r15-incumbent';
import { acceptIncumbentDuty } from './r15-incumbent-custody';
import {
  acknowledgeRecovery,
  dispatchPreparedBackup,
  prepareBackup,
  recoverOwnerWake,
} from './r15-incumbent-recovery';
import { captureIncumbentMessages, type WireEntry } from './r15-incumbent-wire';

type Session = { credential: string; subject: string; expiresAt: string };
export type CustodyProbeRequest = {
  requestId: number;
  url: string;
  businessId: string;
  at: string;
} & (
  | { kind: 'work'; drain?: boolean; keepRunning?: boolean; captureWire?: boolean }
  | { kind: 'read'; session: Session }
  | {
      kind: 'observe';
      session: Session;
      reportId: string;
      proposal: Omit<Parameters<typeof prepareBackup>[1], 'recheckAt'> & { recheckAt: string };
      journal: string;
    }
  | { kind: 'scanWake'; session: Session; reportId: string; key: string }
  | { kind: 'ackRecovery'; session: Session; reportId: string; expectedRevision: number; claimId: string }
  | { kind: 'accept'; session: Session; duty: Parameters<typeof acceptIncumbentDuty>[3] }
);

async function run(input: CustodyProbeRequest) {
  const endpoint = new URL(input.url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port)
    throw new Error('the probe requires disposable loopback Postgres');
  const { db, close } = openDatabase(input.url);
  const { businessId } = input;
  const at = new Date(input.at);
  let keptRunning = false;
  try {
    if (input.kind === 'work') {
      const [{ FakeModelClient }, { startDeskLoop }, { PRODUCTION_DESK_FLAGS, workDeskQueue }] =
        await Promise.all([
          import('@handy-os/agents/testing'),
          import('./desk-loop'),
          import('./desk-worker'),
        ]);
      const wire: WireEntry[] = [];
      const providers = captureIncumbentMessages(`probe-${process.pid}-`, (entry) => wire.push(entry));
      const client = new FakeModelClient({});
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
    const principal = await authenticate(db, provider, { credential, businessId }, at);
    if (!principal) return input.kind === 'read' ? null : 'forbidden';
    if (input.kind === 'read') return await readIncumbentObligations(db, principal, principal.partyId, at);
    if (input.kind === 'observe' || input.kind === 'ackRecovery' || input.kind === 'scanWake') {
      const access = { db, business: principal, readerId: principal.partyId, reportId: input.reportId, at };
      if (input.kind === 'ackRecovery') return await acknowledgeRecovery(access, input);
      if (input.kind === 'scanWake') return await recoverOwnerWake(access, input.key);
      const newlyPrepared = await prepareBackup(access, {
        ...input.proposal,
        recheckAt: new Date(input.proposal.recheckAt),
      });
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
