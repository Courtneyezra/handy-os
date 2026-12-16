/**
 * What the tenant and the landlord are told of a night make-safe visit: who is coming and the arrival
 * time that handyman gave, then that the home is safe. The words say only what the record backs: the
 * time is the one he gave, with no promise beyond it. WhatsApp inside the person's window, otherwise a
 * text or an email, through the one gate.
 */
import {
  customerInputSequence,
  customerWhatsappWindowEnds,
  sendInSlots,
  sendMessage,
  slotKey,
  type GateDeps,
} from '@handy-os/comms';
import {
  greetingFirstName,
  NIGHT_VISIT_LANDLORD_WORDS,
  NIGHT_VISIT_SAFE_LANDLORD_WORDS,
  NIGHT_VISIT_SAFE_TENANT_WORDS,
  NIGHT_VISIT_TENANT_WORDS,
  queueMaxAttempts,
  systemActor,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { addressesOfParty, addressLine } from '@handy-os/identity';
import { and, eq, inArray } from 'drizzle-orm';

const { jobs, nightVisits, parties, properties } = schema;

/** How many keyed tries each message can take: one for each try of its job. */
const SLOTS = queueMaxAttempts('night_visit.told');
const NOTIFIER = systemActor('notification');

const CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** "11:55pm", the way a person says the time, by the UK clock. */
export const arrivalClock = (at: Date): string => CLOCK.format(at).replace(/\s/g, '').toLowerCase();

const pounds = (pence: number) => `£${(pence / 100).toFixed(2).replace(/\.00$/, '')}`;

type Phase = 'accepted' | 'safe';

async function messageTo(scope: BusinessScope, partyId: string, body: string, now: Date) {
  const windowEnds = await customerWhatsappWindowEnds(scope, partyId);
  const hasPhone = (await addressesOfParty(scope, partyId)).some((a) => a.kind === 'phone_e164');
  const channel =
    windowEnds && windowEnds > now ? ('whatsapp' as const) : hasPhone ? ('sms' as const) : ('email' as const);
  return {
    toPartyId: partyId,
    channel,
    body,
    ...(channel === 'email' ? { subject: 'Your home tonight' } : {}),
    preparedThrough: await customerInputSequence(scope, partyId),
  };
}

async function prepare(scope: BusinessScope, visitId: string, phase: Phase, now: Date) {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visitId)));
  // A visit called off after he accepted is not coming: nobody is told it is.
  if (!visit?.handymanPartyId || !visit.arrivalAt || visit.status === 'off') return null;
  if (phase === 'safe' && !visit.safeAt) return null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, visit.handymanPartyId)));
  const [job] = await scope.tx
    .select({ tenant: jobs.tenantPartyId, landlord: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, visit.visitJobId)));
  const [home] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, visit.propertyId)));
  if (!job?.tenant) return null;
  const fill = (words: string, slots: readonly string[]) =>
    words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
  const [tenantParty, landlordParty] = await scope.tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, [job.tenant, job.landlord])))
    .then((rows) => [rows.find((row) => row.id === job.tenant), rows.find((row) => row.id === job.landlord)]);
  const first = (party: { name: string | null } | undefined) =>
    greetingFirstName(party?.name ?? '') ?? 'there';
  const name = greetingFirstName(handyman?.name ?? '') ?? 'Our handyman';
  const at = addressLine(home?.address ?? {}, home?.postcode ?? null);
  const time = arrivalClock(visit.arrivalAt);
  const words =
    phase === 'accepted'
      ? {
          tenant: fill(NIGHT_VISIT_TENANT_WORDS, [first(tenantParty), name, time]),
          landlord: fill(NIGHT_VISIT_LANDLORD_WORDS, [
            first(landlordParty),
            at,
            name,
            time,
            pounds(visit.pricePence),
          ]),
        }
      : {
          tenant: fill(NIGHT_VISIT_SAFE_TENANT_WORDS, [first(tenantParty), name]),
          landlord: fill(NIGHT_VISIT_SAFE_LANDLORD_WORDS, [first(landlordParty), name, at]),
        };
  return {
    jobId: visit.visitJobId,
    tenant: await messageTo(scope, job.tenant, words.tenant, now),
    landlord: await messageTo(scope, job.landlord, words.landlord, now),
  };
}

/** Tell the tenant and the landlord. Safe to repeat: each message has its own key at the gate. */
export async function sendNightVisitNotices(
  db: Database,
  context: BusinessContext,
  input: { visitId: string; phase: Phase },
  deps: GateDeps,
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const ready = await withBusiness(db, context, (scope) => prepare(scope, input.visitId, input.phase, now));
  if (!ready) return 'not_due';
  let sent = false;
  for (const [who, message] of [
    ['tenant', ready.tenant],
    ['landlord', ready.landlord],
  ] as const) {
    const outcome = await sendInSlots(
      SLOTS,
      (slot) =>
        sendMessage(
          db,
          context,
          {
            ...message,
            sender: 'system.notification',
            approver: NOTIFIER,
            jobId: ready.jobId,
            idempotencyKey: slotKey(`night_visit.told:${input.visitId}:${input.phase}:${who}`, slot),
          },
          deps,
        ),
      { everyTry: true },
    );
    if (outcome === 'retry' || outcome === 'exhausted')
      throw new Error(`the ${who} has not been told of the night visit (${outcome})`);
    sent ||= outcome === 'sent';
  }
  return sent ? 'sent' : 'not_due';
}
