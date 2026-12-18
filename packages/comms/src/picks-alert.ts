/**
 * A handyman's WhatsApp alert to a job on the Feed (customer picks). @handy-os/orchestration chooses
 * who is alerted and records each choice (`picks_alerts`, `choosePicksAlerts`); this sends one of them,
 * through the one outbound gate, as `system.handyman_notice`, the same route as his other notices.
 *
 *   "A paid job is up to claim for Wednesday 25 November, morning. The first to claim it gets it."
 *   Reposted after a drop, it says it is urgent; a job paid as Priority says so, and a flexible one
 *   asks him to pick its day, with the day it is to be done by. An `offers` alert
 *   chosen before handymen's prices were retired is not sent.
 *
 * Then the job's title, the area (town and outward postcode, never the door) and a link that opens the
 * job's post on the Feed. Never a price: his pay is on the Feed's claim card.
 *
 * Outside his 24-hour window it goes as the proposed template `picks_job_alert_v1` once the founder
 * has had it approved by Meta and its ContentSid is configured in `comms.approved_templates` as
 * `{ "approved": true, "id": "HX..." }`. While it is pending, it goes as the handyman notice's own
 * approved template (`handy_handyman_notice`: "Handy Services job update: {{1}} ... Open the job in
 * your app: {{4}}"), the same four slots filled the same way. With neither configured the gate
 * refuses it (`window_shut`) and nothing is held for Ben: the job is on the Feed either way, and Ben's
 * own alert (`unclaimed`) still comes at its minutes. Run twice, it sends once.
 */
import { APPROVED_TEMPLATE_SETTING, PICKS_JOB_ALERT_TEMPLATE, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import {
  bookingWords,
  dayWords,
  HANDYMAN_NOTICE_TEMPLATE,
  isSafeHandymanNotice,
  originOf,
} from './handyman-notice';

const { feedPosts, jobClaims, jobs, objectives, picksAlerts, properties, settings } = schema;

const FULL_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const NOTIFIER = systemActor('handyman_notice');

export type PicksAlertResult =
  SendResult | { outcome: 'skipped'; reason: 'not_current' | 'unsafe_notice' | 'providers_unconfigured' };

/** The alert's own line, as he reads it. */
export function picksAlertLine(claim: {
  day: string;
  slot: 'am' | 'pm' | 'full_day' | 'evening';
  urgent: boolean;
  priority?: boolean;
  /** A flexible job: he picks its day, up to this one. */
  flexThrough?: string | null;
}): string {
  if (claim.flexThrough)
    return `A paid job needs a day: pick yours, to be done by ${dayWords(claim.flexThrough)}. The first to take it gets it.`;
  const when = bookingWords([claim.day], claim.slot);
  const job = claim.priority ? 'paid Priority job' : 'paid job';
  return claim.urgent
    ? `Urgent: a ${job} needs a handyman for ${when}. The first to claim it gets it.`
    : `A ${job} is up to claim for ${when}. The first to claim it gets it.`;
}

/** The alert's own template once it is approved and configured; the handyman notice's until then. */
async function alertTemplate(scope: BusinessScope): Promise<string> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, APPROVED_TEMPLATE_SETTING)));
  const own =
    row?.value && typeof row.value === 'object' && !Array.isArray(row.value)
      ? (row.value as Record<string, unknown>)[PICKS_JOB_ALERT_TEMPLATE]
      : null;
  const approved = !!own && typeof own === 'object' && 'approved' in own && own.approved === true;
  return approved ? PICKS_JOB_ALERT_TEMPLATE : HANDYMAN_NOTICE_TEMPLATE;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

async function jobFacts(scope: BusinessScope, jobId: string) {
  const [row] = await scope.tx
    .select({
      title: objectives.title,
      address: properties.address,
      postcode: properties.postcode,
      closedAt: jobs.closedAt,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!row) return null;
  const address = row.address && typeof row.address === 'object' ? row.address : {};
  const town = text('town' in address ? address.town : null);
  const outward = text(row.postcode)?.split(/\s+/)[0] ?? null;
  const area = [town, outward && !FULL_POSTCODE.test(outward) ? outward : null].filter(Boolean).join(' ');
  return { title: text(row.title) ?? 'a job', area: area || 'your area', closed: !!row.closedAt };
}

/** Send one chosen alert. The read happens first; the send is the gate's own transaction. */
export async function sendPicksAlert(
  db: Database,
  context: BusinessContext,
  alertId: string,
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<PicksAlertResult> {
  const prepared = await withBusiness(db, context, async (scope) => {
    const [alert] = await scope.tx
      .select()
      .from(picksAlerts)
      .where(and(eq(picksAlerts.businessId, scope.businessId), eq(picksAlerts.id, alertId)));
    if (!alert || alert.kind !== 'claimable') return null;
    const facts = await jobFacts(scope, alert.jobId);
    if (!facts || facts.closed) return null;
    const [claim] = await scope.tx
      .select({
        status: jobClaims.status,
        day: jobClaims.day,
        slot: jobClaims.slot,
        urgent: jobClaims.urgent,
        priorityThrough: jobClaims.priorityThrough,
        flexThrough: jobClaims.flexThrough,
      })
      .from(jobClaims)
      .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, alert.subjectId)));
    // Claimed already, or given up: nothing to tell him.
    if (!claim || claim.status !== 'open') return null;
    const line = picksAlertLine({
      day: claim.day,
      slot: claim.slot,
      urgent: claim.urgent,
      priority: claim.priorityThrough !== null,
      flexThrough: claim.flexThrough,
    });
    const [post] = await scope.tx
      .select({ id: feedPosts.id })
      .from(feedPosts)
      .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.jobId, alert.jobId)));
    const origin = await originOf(scope);
    const link = `${origin ?? ''}/feed${post ? `?post=${post.id}` : ''}`;
    return { alert, facts, line, link, origin, template: await alertTemplate(scope) };
  });
  if (!prepared) return { outcome: 'skipped', reason: 'not_current' };
  const { alert, facts, line, link, origin, template } = prepared;
  const body = `${line} ${facts.title} in ${facts.area}. ${link}`;
  if (!isSafeHandymanNotice(body)) return { outcome: 'skipped', reason: 'unsafe_notice' };
  if (!deps.providers) return { outcome: 'skipped', reason: 'providers_unconfigured' };
  return sendMessage(
    db,
    context,
    {
      sender: 'system.handyman_notice',
      approver: NOTIFIER,
      toPartyId: alert.contractorPartyId,
      channel: 'whatsapp',
      body,
      ...(origin
        ? {
            closedWindowTemplate: {
              id: template,
              variables: { '1': line, '2': facts.title, '3': facts.area, '4': link },
            },
          }
        : {}),
      idempotencyKey: `handyman.picks_alert:${alert.id}`,
      jobId: alert.jobId,
    },
    { ...deps, providers: deps.providers },
  );
}
