/**
 * What a job's post shows once the customer keeps one of an either-or pair: that one alone, named
 * plainly and counted. The stored parts stay as posted, because the guesses are held against their
 * places, so the pick is read from the quote's lines each time the post is shown.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';

const { quoteLines, quoteVersions, quotes } = schema;

type FeedPostPart = (typeof schema.feedPosts.$inferSelect)['parts'][number];

/** A part as a post shows it, with its place among the stored parts, which its guesses are held against. */
export type ShownPart = FeedPostPart & { part: number };

/** A job nobody has titled yet: its title says nothing, so the Feed makes one from its parts. */
export const UNTITLED = 'New enquiry';

/** The statuses of the version that carries Handy's price: unanswered there, a pair is still open. */
const STANDING: ReadonlySet<string> = new Set(['draft', 'approved']);

/** About what fits on one line of a phone at the Feed's title size. */
const FEED_TITLE_LINE = 40;

/** A title or a part as the Feed shows it: trimmed, and starting with a capital. */
export const worded = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.slice(0, 1).toUpperCase() + trimmed.slice(1);
};

/**
 * The post's one-line title: the job's own when it has one that fits, otherwise its first part,
 * with a count when there are more.
 */
export function titleOf(jobTitle: string, parts: readonly FeedPostPart[]): string {
  const own = jobTitle.trim();
  const named = own !== '' && own.toLowerCase() !== UNTITLED.toLowerCase();
  const sold = parts.filter((part) => part.insteadOf === undefined).length;
  if (named && (sold <= 1 || own.length <= FEED_TITLE_LINE)) return worded(own);
  const first = parts[0]!.title;
  return sold > 1 ? `${first.slice(0, FEED_TITLE_LINE)} +${sold - 1} more` : first;
}

type Post = Pick<typeof schema.feedPosts.$inferSelect, 'jobId' | 'title' | 'parts'>;

export async function shownPost(
  scope: BusinessScope,
  post: Post,
): Promise<{ title: string; parts: ShownPart[] }> {
  const passed = await passedOver(scope, post);
  const parts = post.parts.flatMap((held, part): ShownPart[] => {
    if (passed.has(part)) return [];
    const { insteadOf, ...rest } = held;
    return [{ ...rest, part, ...(insteadOf === undefined || passed.has(insteadOf) ? {} : { insteadOf }) }];
  });
  // A title made from the parts may name the one passed over, so it is made again from those left.
  const fromParts = passed.size > 0 && post.title === titleOf(UNTITLED, post.parts);
  return { title: fromParts ? titleOf(UNTITLED, parts) : post.title, parts };
}

/** The places of the parts the customer passed over: the other one of each pair they have answered. */
async function passedOver(scope: BusinessScope, post: Post): Promise<Set<number>> {
  const pairs = post.parts.flatMap((option, at) => {
    if (option.insteadOf === undefined) return [];
    const partner = post.parts[option.insteadOf];
    return partner?.lineKey && option.lineKey
      ? [
          [
            { at: option.insteadOf, key: partner.lineKey },
            { at, key: option.lineKey },
          ] as const,
        ]
      : [];
  });
  const passed = new Set<number>();
  if (!post.jobId || !pairs.length) return passed;
  const rows = await scope.tx
    .select({
      versionId: quoteVersions.id,
      versionStatus: quoteVersions.status,
      lineKey: quoteLines.lineKey,
      status: quoteLines.status,
    })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quotes.businessId, scope.businessId),
        eq(quotes.jobId, post.jobId),
        isNotNull(quoteLines.eitherOr),
        inArray(
          quoteLines.lineKey,
          pairs.flatMap((pair) => pair.map((side) => side.key)),
        ),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo));
  for (const [one, other] of pairs) {
    const statusIn = (versionId: string, key: string) =>
      rows.find((row) => row.versionId === versionId && row.lineKey === key)?.status;
    // Newest first. A version made after the pick carries only the kept line, and a handyman's price
    // she did not take offers both unanswered however new it is: neither says what she kept.
    for (const row of rows) {
      if (row.lineKey !== one.key) continue;
      const first = row.status;
      const second = statusIn(row.versionId, other.key);
      if (second === undefined) continue;
      if (first === 'declined' && second === 'accepted') passed.add(one.at);
      else if (first === 'accepted' && second === 'declined') passed.add(other.at);
      else if (!STANDING.has(row.versionStatus)) continue;
      break;
    }
  }
  return passed;
}
