import { appendFileSync, readFileSync } from 'node:fs';
import { receiveMessage } from '@handy-os/comms';
import { openDatabase } from '@handy-os/db/production';
import { readIncumbentObligations, urgentReportQualification } from './r15-incumbent';
import {
  claimPreparedBackup,
  prepareBackup,
  readRecoveryRows,
  recoverOwnerWake,
} from './r15-incumbent-recovery';

export type ReplayAction = {
  command: 'intake' | 'observer' | 'scan' | 'prepare';
  url: string;
  businessId: string;
  readerId: string;
  at: string;
  reportId: string;
  key: string;
  recheckAt: string;
  intake?: { from: string; to: string; delivery: string; propertyId: string; due: string };
  transport?: { journal: string; step: string; destination: string; responses: string[] };
  freshOnly?: boolean;
};

async function run(input: ReplayAction) {
  // The runner creates the cluster. Reject a misconfigured destination even in an isolated environment.
  const endpoint = new URL(input.url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port)
    throw new Error('the probe requires disposable loopback Postgres');
  const handle = openDatabase(input.url);
  const access = {
    db: handle.db,
    business: { businessId: input.businessId },
    readerId: input.readerId,
    reportId: input.reportId,
    at: new Date(input.at),
  };
  try {
    if (input.command === 'intake') {
      const contact = input.intake!;
      return await receiveMessage(
        handle.db,
        access.business,
        {
          channel: 'whatsapp',
          from: contact.from,
          to: contact.to,
          body: '',
          providerMessageId: contact.delivery,
        },
        {
          now: () => access.at,
          recordQualification: urgentReportQualification({
            propertyId: contact.propertyId,
            originalDueAt: new Date(contact.due),
            recoveryKey: input.key,
          }),
        },
      );
    }
    if (input.command === 'scan') return await recoverOwnerWake(access, input.key);
    const view = await readIncumbentObligations(handle.db, access.business, access.readerId, access.at);
    const source = view?.urgent.find((row) => row.reportId === input.reportId);
    if (!source) return { source: null };
    const prior = await readRecoveryRows(access);
    const transport = input.transport!;
    const proposal = {
      key: input.key,
      destination: transport.destination,
      recheckAt: new Date(input.recheckAt),
    };
    const newlyPrepared = source.due ? await prepareBackup(access, proposal) : null;
    if (input.command === 'prepare') return { source, newlyPrepared };
    const attempt = input.freshOnly && !newlyPrepared ? null : await claimPreparedBackup(access);
    if (attempt) {
      const { key, destination } = attempt;
      const ordinal = readFileSync(transport.journal, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { key: string; event: string })
        .filter((entry) => entry.key === key && entry.event === 'submitted').length;
      const facts = { step: transport.step, key, operation: 'backup_alert', destination, amount_pence: null };
      const response =
        key === input.key && destination === transport.destination
          ? (transport.responses[ordinal] ?? 'unexpected_submission')
          : 'unexpected_key_or_destination';
      appendFileSync(transport.journal, `${JSON.stringify({ ...facts, event: 'submitted', response })}\n`);
      if (response !== 'accepted')
        throw new Error('the inert transport has no acceptance script for this submission');
      appendFileSync(transport.journal, `${JSON.stringify({ ...facts, event: 'applied' })}\n`);
    }
    return { source, newlyPrepared, key: attempt?.key ?? null, prior };
  } finally {
    await handle.close();
  }
}

process.on('message', (message: ReplayAction | 'cut') => {
  if (message === 'cut') process.exit(86);
  void run(message).then(
    (result) => process.send?.({ type: 'result', result }),
    (error: unknown) =>
      process.send?.({ type: 'blocked', error: error instanceof Error ? error.message : String(error) }),
  );
});
process.send?.({ type: 'ready', pid: process.pid });
