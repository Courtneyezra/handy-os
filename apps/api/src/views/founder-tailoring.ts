/**
 * The founder's comparison of today's tailoring against the standard version (HAO-1096, Part 1): of
 * the customers placed in each version since the test began, how many were quoted and how many
 * booked, with each share's 95% range, the difference between the two, a split by whether the desk
 * held a said cue, and three quick signals (quote opened, Book tapped, wrote back within a day).
 *
 * Read from the placement kept on each case file, the first quote sends, the page interactions and
 * the paid checkouts. Counts run from the moment the test began, not over the 90-day window the rest
 * of the page uses, and by period when the share has moved. A customer counts once, by party. A
 * tenant's repair that a landlord pays for always gets the tailored version, so it is left out. With
 * more than one period the answer is drawn from each period's own difference, never from pooled counts.
 * Nothing here writes, and no customer's words are read.
 */
import {
  DEFAULT_STANDARD_PERCENT,
  TAILORING_SETTING,
  TailoringSetting,
  type TailoredAgainstStandard,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readTailoring } from '@handy-os/desk';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { bookedShare } from './booked-share';
import { firstQuoteSends } from './founder';

const { caseFiles, events, jobs, quoteVersions, quotes, settingVersions, settings, turns } = schema;
const DAY_MS = 86_400_000;

/** The shape of any booked share, whether the view builds it or the contract carries it. */
type Share = Pick<ReturnType<typeof bookedShare>, 'opened'> & {
  rate: number | null;
  low: number | null;
  high: number | null;
};

/**
 * Standard minus tailored in percentage points of the booked share, with Newcombe's 95% range built
 * from each share's Wilson range, which stays honest with small groups. Null while either has no one.
 */
export function differenceRange(standard: Share, tailored: Share) {
  if (standard.rate === null || tailored.rate === null) return null;
  const [p1, l1, u1] = [standard.rate, standard.low!, standard.high!];
  const [p2, l2, u2] = [tailored.rate, tailored.low!, tailored.high!];
  const d = p1 - p2;
  const low = d - Math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2);
  const high = d + Math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2);
  return { points: d * 100, low: low * 100, high: high * 100 };
}

/**
 * The periods' own differences, each weighted by how many customers could speak to it (the harmonic
 * size of its two groups), so a change in booking rate over time cannot favour the version that took
 * more of the later customers. The range treats each period's width as 1.96 standard errors.
 */
export function combined(spans: { t: Share; s: Share; difference: ReturnType<typeof differenceRange> }[]) {
  const usable = spans.flatMap(({ t, s, difference }) =>
    difference ? [{ d: difference, w: (t.opened * s.opened) / (t.opened + s.opened) }] : [],
  );
  const total = usable.reduce((sum, u) => sum + u.w, 0);
  if (!usable.length || total === 0) return null;
  const points = usable.reduce((sum, u) => sum + u.w * u.d.points, 0) / total;
  const variance = usable.reduce((sum, u) => sum + (u.w * ((u.d.high - u.d.low) / 3.92)) ** 2, 0);
  const half = (1.96 * Math.sqrt(variance)) / total;
  return { points, low: points - half, high: points + half };
}

interface Customer {
  version: 'tailored' | 'standard';
  placedAt: Date;
  saidCue: boolean;
  quoted: boolean;
  opened: boolean;
  tapped: boolean;
  wroteBack: boolean;
  booked: boolean;
}

export async function tailoredAgainstStandard(
  scope: BusinessScope,
  now: Date,
): Promise<TailoredAgainstStandard> {
  const setting = await readTailoring(scope);
  const since = setting.since ? new Date(setting.since) : null;
  const placed = await scope.tx
    .select({
      partyId: caseFiles.partyId,
      jobId: caseFiles.jobId,
      version: sql<string>`${caseFiles.record} -> 'tailoring' ->> 'version'`,
      at: sql<string>`${caseFiles.record} -> 'tailoring' ->> 'at'`,
      saidCue: sql<boolean>`exists (select 1 from jsonb_array_elements(coalesce(${caseFiles.record} -> 'context' -> 'presentations', '[]'::jsonb)) r where r ->> 'saidCue' = 'true')`,
    })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        sql`${caseFiles.record} -> 'tailoring' ->> 'version' in ('tailored', 'standard')`,
      ),
    )
    .orderBy(asc(caseFiles.openedAt));

  const jobIds = [...new Set(placed.flatMap((row) => (row.jobId ? [row.jobId] : [])))];
  const tenants = new Map<string, string>();
  const opened = new Set<string>();
  const tapped = new Set<string>();
  const paid = new Set<string>();
  const wrote = new Set<string>();
  const sends = await firstQuoteSends(scope, now);
  if (jobIds.length) {
    for (const row of await scope.tx
      .select({ id: jobs.id, tenant: jobs.tenantPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds))))
      if (row.tenant) tenants.set(row.id, row.tenant);
    const name = sql<string>`${events.payload} ->> 'name'`;
    for (const row of await scope.tx
      .select({ jobId: quotes.jobId, name })
      .from(events)
      .innerJoin(
        quoteVersions,
        and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
      )
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'quote_page.interaction'),
          inArray(name, ['quote_opened', 'book_tapped']),
          inArray(quotes.jobId, jobIds),
        ),
      )) {
      if (row.name === 'quote_opened') opened.add(row.jobId);
      else tapped.add(row.jobId);
    }
    for (const row of await scope.tx
      .select({ jobId: events.jobId })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'checkout.paid'),
          inArray(events.jobId, jobIds),
        ),
      ))
      if (row.jobId) paid.add(row.jobId);
    for (const row of await scope.tx
      .select({ jobId: turns.jobId, at: turns.occurredAt })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          inArray(turns.jobId, jobIds),
          eq(turns.direction, 'inbound'),
        ),
      )) {
      const sent = row.jobId ? sends.get(row.jobId) : undefined;
      if (sent && row.at > sent && row.at.getTime() - sent.getTime() <= DAY_MS) wrote.add(row.jobId!);
    }
  }

  const byParty = new Map<string, Customer>();
  let excluded = 0;
  for (const row of placed) {
    // Only the tenant's own conversation is a tenant repair: a landlord's own job at a let home also names a tenant.
    if (row.jobId && tenants.get(row.jobId) === row.partyId) {
      excluded += 1;
      continue;
    }
    const placedAt = new Date(row.at);
    if (!since || placedAt < since) continue;
    const customer =
      byParty.get(row.partyId) ??
      ({
        version: row.version as Customer['version'],
        placedAt,
        saidCue: false,
        quoted: false,
        opened: false,
        tapped: false,
        wroteBack: false,
        booked: false,
      } satisfies Customer);
    const job = row.jobId;
    customer.saidCue ||= row.saidCue;
    if (job && sends.has(job)) {
      customer.quoted = true;
      customer.opened ||= opened.has(job);
      customer.tapped ||= tapped.has(job);
      customer.wroteBack ||= wrote.has(job);
      customer.booked ||= paid.has(job);
    }
    byParty.set(row.partyId, customer);
  }
  const quoted = [...byParty.values()].filter((c) => c.quoted);

  const group = (rows: Customer[]) => ({
    ...bookedShare(rows.length, rows.filter((c) => c.booked).length),
    quoteOpened: rows.filter((c) => c.opened).length,
    bookTapped: rows.filter((c) => c.tapped).length,
    wroteBack: rows.filter((c) => c.wroteBack).length,
  });
  const of = (rows: Customer[], version: Customer['version']) => rows.filter((c) => c.version === version);

  // The periods the share held over, from the setting's history: a customer is in the one they were placed in.
  const history = await scope.tx
    .select({ value: settingVersions.value, at: settingVersions.changedAt })
    .from(settingVersions)
    .innerJoin(
      settings,
      and(eq(settings.businessId, settingVersions.businessId), eq(settings.id, settingVersions.settingId)),
    )
    .where(and(eq(settingVersions.businessId, scope.businessId), eq(settings.key, TAILORING_SETTING)))
    .orderBy(asc(settingVersions.version));
  const periods: { from: Date; standardPercent: number }[] = since
    ? [{ from: since, standardPercent: DEFAULT_STANDARD_PERCENT }]
    : [];
  for (const row of history) {
    const read = TailoringSetting.safeParse(row.value);
    if (!read.success) continue;
    const last = periods[periods.length - 1];
    if (!last) continue;
    if (row.at <= last.from) last.standardPercent = read.data.standardPercent;
    else if (read.data.standardPercent !== last.standardPercent)
      periods.push({ from: row.at, standardPercent: read.data.standardPercent });
  }

  const tailored = group(of(quoted, 'tailored'));
  const standard = group(of(quoted, 'standard'));
  const spans = periods.map((period, i) => {
    const end = periods[i + 1]?.from;
    const inside = quoted.filter((c) => c.placedAt >= period.from && (!end || c.placedAt < end));
    const t = group(of(inside, 'tailored'));
    const s = group(of(inside, 'standard'));
    return { period, inside, t, s, difference: differenceRange(s, t) };
  });
  const latest = spans[spans.length - 1];
  const byCueRows = latest ? latest.inside : quoted;
  return {
    enabled: setting.enabled,
    since: setting.since,
    standardPercent: setting.standardPercent,
    periods: spans.map(({ period, t, s, difference }) => ({
      from: period.from.toISOString(),
      standardPercent: period.standardPercent,
      tailored: t,
      standard: s,
      difference,
    })),
    tailored,
    standard,
    difference: spans.length > 1 ? combined(spans) : differenceRange(standard, tailored),
    byCueFrom: latest ? latest.period.from.toISOString() : null,
    byCue: [true, false].map((saidCue) => {
      const rows = byCueRows.filter((c) => c.saidCue === saidCue);
      const share = (v: Customer['version']) => {
        const mine = of(rows, v);
        return bookedShare(mine.length, mine.filter((c) => c.booked).length);
      };
      return { saidCue, tailored: share('tailored'), standard: share('standard') };
    }),
    excluded,
  };
}
