/**
 * What a job's Feed post says about each part beyond its title: the sizes, what the part involves,
 * who brings the materials, what the price covers and does not, what is still to check on arrival,
 * and a caption for each picture. A handyman prices a job from its post under customer picks, so
 * the post carries what the job already knows.
 *
 * Read from the job each time the post is shown, never stored on the post. A post's parts are
 * fixed once posted, because the guesses are held against them (`feed.ts`), but the scope and the
 * quote behind them are revised: read at view time, a revised scope, an answered question or a
 * newly described picture shows at once with no second copy to bring up to date, and a customer's
 * erasure, which redacts the job, the quote's words and the case file, empties these with them.
 *
 * Built from:
 *   detail, description   the scope line's `detail` (`jobs.scope.lines[]`); the quote line's steps
 *                         stand in for a description the scope does not give
 *   supply                the quote line's materials (`quote_line_materials`, each the customer's
 *                         or the handyman's), then the assumptions, then what the customer said
 *                         they supply (the case file's `customer_supplies_<material>` facts)
 *   included, notIncluded the quote line's steps and the assumptions; the scope's and the quote's
 *                         `notIncluded`
 *   checkOnArrival        the newest quote version's open questions, each on the part it is about
 *   summary               the parts' supply
 *   caption, part         the description the desk holds for the picture (the case file's
 *                         `media_image` and `media_video` facts, whose source is the document)
 *
 * Never Handy's estimate, a price or a length of time, and nothing that identifies a person: the
 * rules are `feedSafe` and `feedCaption` in @handy-os/domain.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  customerSuppliedIn,
  feedCaption,
  feedPartText,
  feedSafe,
  feedSafeList,
  feedSummary,
  feedSupply,
  ownersByWords,
  questionOwners,
  stillToConfirm,
  type FeedLineWords,
} from '@handy-os/domain';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';

const { caseFiles, jobs, parties, quoteLineMaterials, quoteLines, quoteVersions, quotes, skus } = schema;

type PartView = FeedPostView['parts'][number];

/** What a part of a job's post says beyond its title and its times. */
export type JobPartWords = Required<
  Pick<PartView, 'detail' | 'description' | 'supply' | 'included' | 'notIncluded' | 'checkOnArrival'>
>;

export interface JobPostWords {
  summary: string;
  /** One per part of the post, in the post's order. */
  parts: JobPartWords[];
  /** By document: the picture's caption, and the part it is of. */
  media: Map<string, { caption: string | null; part: number | null }>;
}

/** The post as this reads it: a row of `feed_posts`, or as much of one. */
export interface JobPostRead {
  kind: string;
  jobId: string | null;
  customerPartyId: string | null;
  redactedAt: Date | null;
  parts: ReadonlyArray<{ title: string; insteadOf?: number; lineKey?: string }>;
  media: ReadonlyArray<{ documentId: string }>;
}

interface ScopeLine {
  lineId: string | null;
  title: string;
  detail: string | null;
  category: string | null;
  assumptions: string[];
  notIncluded: string[];
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const words = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const scopeLinesOf = (scope: unknown): ScopeLine[] => {
  const lines = record(scope).lines;
  return (Array.isArray(lines) ? lines : []).flatMap((item): ScopeLine[] => {
    const line = record(item);
    const title = words(line.title);
    return title
      ? [
          {
            lineId: words(line.lineId),
            title,
            detail: words(line.detail),
            category: words(line.category),
            assumptions: list(line.assumptions),
            notIncluded: list(line.notIncluded),
          },
        ]
      : [];
  });
};

/** For each of `titles`, the one of `items` it is: the same title first, else the same place in an equal count. */
function matched<T>(
  titles: readonly string[],
  items: readonly T[],
  titleOf: (item: T) => string,
): (T | null)[] {
  const free = new Set(items);
  const byTitle = titles.map((title) => {
    const found = [...free].find((item) => same(titleOf(item), title)) ?? null;
    if (found) free.delete(found);
    return found;
  });
  if (titles.length !== items.length) return byTitle;
  return byTitle.map((found, index) => found ?? (free.has(items[index]!) ? items[index]! : null));
}

const TRUE = /^(?:true|yes|y)\b/i;

/** What the desk's record of the job holds for the Feed: each picture's description, and what the customer said they supply. */
async function caseWordsOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ described: Map<string, string>; supplies: string[] }> {
  const rows = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.jobId, jobId),
        isNull(caseFiles.redactedAt),
      ),
    )
    .orderBy(asc(caseFiles.openedAt), asc(caseFiles.id));
  const described = new Map<string, string>();
  const said = new Map<string, boolean>();
  for (const row of rows) {
    const file = record(row.record);
    // The turn's own description first, so the fact made from it, which may be newer, wins.
    for (const turn of Array.isArray(file.turns) ? file.turns : [])
      for (const item of Array.isArray(record(turn).media) ? (record(turn).media as unknown[]) : []) {
        const media = record(item);
        const text = words(record(media.description).description);
        if (typeof media.id === 'string' && text) described.set(media.id, text);
      }
    for (const item of Array.isArray(file.facts) ? file.facts : []) {
      const fact = record(item);
      const key = words(fact.key);
      const value = words(fact.value);
      if (!key || !value) continue;
      const source = record(fact.source);
      if (source.kind === 'media_description' && typeof source.mediaId === 'string')
        described.set(source.mediaId, value);
      else if (key.startsWith('customer_supplies_'))
        said.set(key.slice('customer_supplies_'.length).replaceAll('_', ' '), TRUE.test(value.trim()));
    }
  }
  return { described, supplies: [...said].filter(([, yes]) => yes).map(([material]) => material) };
}

/**
 * What a job's post says beyond its titles, or null when it has nothing to say: it is not a job's
 * post, or erasure has removed the customer's words from it.
 */
export async function jobPostWords(scope: BusinessScope, post: JobPostRead): Promise<JobPostWords | null> {
  if (post.kind !== 'job' || !post.jobId || post.redactedAt || !post.parts.length) return null;
  const jobId = post.jobId;
  const [job] = await scope.tx
    .select({ scope: jobs.scope, tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  // Both names on a tenant's repair: neither the landlord's nor the tenant's belongs on the post.
  const named = [post.customerPartyId, job.tenantPartyId].filter((id): id is string => !!id);
  const people = named.length
    ? await scope.tx
        .select({ name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, named)))
    : [];
  const names = people.flatMap((person) => person.name ?? []);

  const [version] = await scope.tx
    .select({ id: quoteVersions.id, openQuestions: quoteVersions.openQuestions })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  const sold = version
    ? (
        await scope.tx
          .select({
            id: quoteLines.id,
            lineKey: quoteLines.lineKey,
            title: quoteLines.description,
            status: quoteLines.status,
            category: quoteLines.category,
            assumptions: quoteLines.assumptions,
            notIncluded: quoteLines.notIncluded,
            scopeSteps: quoteLines.scopeSteps,
          })
          .from(quoteLines)
          .where(
            and(
              eq(quoteLines.businessId, scope.businessId),
              eq(quoteLines.quoteVersionId, version.id),
              // An either-or option is a part's words only on a post made with its pair: open, or the
              // one kept once she has picked it.
              ...(post.parts.some((part) => part.lineKey !== undefined) ? [] : [eq(quoteLines.spare, false)]),
            ),
          )
          .orderBy(asc(quoteLines.position), asc(quoteLines.id))
      ).filter((line) => line.status !== 'declined' && line.title.trim())
    : [];
  // A receipt is what was bought on the day, after the job was priced: not what the part needs.
  const materials = sold.length
    ? await scope.tx
        .select({
          quoteLineId: quoteLineMaterials.quoteLineId,
          name: quoteLineMaterials.name,
          skuName: skus.name,
          customerSupplies: quoteLineMaterials.customerSupplies,
        })
        .from(quoteLineMaterials)
        .leftJoin(
          skus,
          and(eq(skus.businessId, quoteLineMaterials.businessId), eq(skus.id, quoteLineMaterials.skuId)),
        )
        .where(
          and(
            eq(quoteLineMaterials.businessId, scope.businessId),
            inArray(
              quoteLineMaterials.quoteLineId,
              sold.map((line) => line.id),
            ),
            inArray(quoteLineMaterials.source, ['price_list', 'allowance']),
          ),
        )
        .orderBy(asc(quoteLineMaterials.createdAt), asc(quoteLineMaterials.id))
    : [];

  const titles = post.parts.map((part) => part.title);
  const lines = matched(titles, sold, (line) => line.title);
  const scoped = scopeLinesOf(job.scope);
  // A scope line is its quote line's by key; one with no key is the part's by title or place.
  const keyed = lines.map((line) => (line && scoped.find((item) => item.lineId === line.lineKey)) || null);
  const unkeyed = matched(
    titles,
    scoped.filter((item) => !keyed.includes(item)),
    (item) => item.title,
  );
  const scopeLines = keyed.map((line, index) => line ?? unkeyed[index] ?? null);
  const about: FeedLineWords[] = titles.map((title, index) => ({
    title,
    detail: scopeLines[index]?.detail ?? null,
    category: lines[index]?.category ?? scopeLines[index]?.category ?? null,
  }));
  /** The parts a sentence is of: its own, or every part when it is of the whole job. */
  const partsOf = (owners: number[]): number[] => (owners.length ? owners : titles.map((_, index) => index));

  // Every assumption any line carries: a question written on the wrong line is read with the rest
  // and given back to the part it is about.
  const assumptions = titles.map((_, index) => [
    ...(scopeLines[index]?.assumptions ?? []),
    ...list(lines[index]?.assumptions),
  ]);
  const everyAssumption = [
    ...scoped.flatMap((line) => line.assumptions),
    ...sold.flatMap((line) => list(line.assumptions)),
  ];
  const questions = [
    ...(Array.isArray(version?.openQuestions) ? version.openQuestions : []).flatMap((item) => {
      const question = words(record(item).question);
      return question ? [{ question, field: words(record(item).field) }] : [];
    }),
    ...everyAssumption.flatMap((assumption) => {
      const question = stillToConfirm(assumption);
      return question ? [{ question, field: null }] : [];
    }),
  ];
  const toCheck = titles.map((): string[] => []);
  for (const item of questions) {
    const question = feedSafe(item.question);
    if (!question) continue;
    for (const index of partsOf(questionOwners(item, about)))
      if (!toCheck[index]!.some((held) => same(held, question))) toCheck[index]!.push(question);
  }

  const held = await caseWordsOf(scope, jobId);
  /** Which parts are the job as sold: an either-or option is not one more of it. */
  const asSold = post.parts.map((part) => part.insteadOf === undefined);
  const said = titles.map((): string[] => []);
  for (const material of held.supplies) {
    const owners = ownersByWords(material, about);
    // What she supplies for no part in particular is said on a part only when there is just the one.
    for (const index of owners.length ? owners : asSold.filter(Boolean).length === 1 ? [0] : [])
      said[index]!.push(material);
  }

  const supplies = titles.map((_, index) =>
    feedSupply({
      materials: materials
        .filter((material) => material.quoteLineId === lines[index]?.id)
        .map((material) => ({
          name: material.skuName ?? material.name ?? '',
          customerSupplies: material.customerSupplies,
        }))
        .filter((material) => material.name.trim()),
      assumptions: assumptions[index]!,
      said: said[index]!,
    }),
  );
  const parts = titles.map((_, index): JobPartWords => {
    const steps = feedSafeList(list(lines[index]?.scopeSteps));
    const text = feedPartText(scopeLines[index]?.detail, steps);
    const stated = assumptions[index]!.filter(
      (assumption) => !stillToConfirm(assumption) && !customerSuppliedIn(assumption),
    );
    const { by, note } = supplies[index]!;
    return {
      detail: text.detail,
      description: text.description,
      supply: { by, note },
      // Steps that already stand in for the description are not said twice.
      included: feedSafeList([...steps.slice(text.fromSteps ? 2 : 0), ...stated]),
      notIncluded: feedSafeList([
        ...(scopeLines[index]?.notIncluded ?? []),
        ...list(lines[index]?.notIncluded),
      ]),
      checkOnArrival: toCheck[index]!,
    };
  });

  const media = new Map<string, { caption: string | null; part: number | null }>();
  for (const { documentId } of post.media) {
    const description = held.described.get(documentId);
    if (!description) continue;
    const shown = description.split(/\s*\b(?:Defects|Text seen|Not shown):/)[0]!;
    const owners = ownersByWords(shown, about);
    media.set(documentId, {
      caption: feedCaption(description, names),
      part: owners.length === 1 ? owners[0]! : null,
    });
  }
  return { summary: feedSummary(supplies.filter((_, at) => asSold[at])), parts, media };
}
