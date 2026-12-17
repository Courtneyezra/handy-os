/**
 * What each handyman says he can do: a yes or no to every sub-category (`JOB_SUBCATEGORY_LIST`).
 * No row is unanswered. A yes is his own word; Ben may take one away. Matching reads the answers
 * through `coversNeeds` so a job is offered only to a handyman with a yes for every line.
 */
import { JOB_SUBCATEGORIES, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';
import { holdsNeededSkill, type JobNeeds } from './job-needs';

const { events, handymanAbilities } = schema;

export type AbilityAnswer = 'yes' | 'no';
export type AbilityAnswers = ReadonlyMap<string, AbilityAnswer>;

/** Every answer held, by handyman. A handyman with none is absent. */
export async function loadAbilities(scope: BusinessScope): Promise<Map<string, Map<string, AbilityAnswer>>> {
  const rows = await scope.tx
    .select({
      partyId: handymanAbilities.partyId,
      subcategory: handymanAbilities.subcategory,
      answer: handymanAbilities.answer,
    })
    .from(handymanAbilities)
    .where(eq(handymanAbilities.businessId, scope.businessId));
  const out = new Map<string, Map<string, AbilityAnswer>>();
  for (const row of rows) {
    const held = out.get(row.partyId) ?? new Map<string, AbilityAnswer>();
    held.set(row.subcategory, row.answer);
    out.set(row.partyId, held);
  }
  return out;
}

/** One handyman's answers, every sub-category in list order, null where he has not answered. */
export async function abilitiesOf(
  scope: BusinessScope,
  partyId: string,
): Promise<{ subcategory: string; answer: AbilityAnswer | null }[]> {
  const held = (await loadAbilities(scope)).get(partyId);
  return JOB_SUBCATEGORIES.map((subcategory) => ({ subcategory, answer: held?.get(subcategory) ?? null }));
}

/** Whether he has answered every sub-category: the profile gap closes then. */
export const answeredAll = (held: AbilityAnswers | undefined): boolean =>
  !!held && JOB_SUBCATEGORIES.every((key) => held.has(key));

/**
 * Records his answer to one sub-category. The same answer again changes nothing and records no
 * event; each change is one event.
 */
export async function answerAbility(
  scope: BusinessScope,
  input: {
    partyId: string;
    subcategory: string;
    answer: AbilityAnswer;
    by: 'handyman' | 'desk';
    actor: Actor;
  },
  now: Date = new Date(),
): Promise<void> {
  const [row] = await scope.tx
    .select({ id: handymanAbilities.id, answer: handymanAbilities.answer })
    .from(handymanAbilities)
    .where(
      and(
        eq(handymanAbilities.businessId, scope.businessId),
        eq(handymanAbilities.partyId, input.partyId),
        eq(handymanAbilities.subcategory, input.subcategory),
      ),
    )
    .for('update');
  if (row?.answer === input.answer) return;
  let subjectId = row?.id;
  if (row) {
    await scope.tx
      .update(handymanAbilities)
      .set({ answer: input.answer, answeredBy: input.by, updatedAt: now })
      .where(and(eq(handymanAbilities.businessId, scope.businessId), eq(handymanAbilities.id, row.id)));
  } else {
    const [created] = await scope.tx
      .insert(handymanAbilities)
      .values({
        businessId: scope.businessId,
        partyId: input.partyId,
        subcategory: input.subcategory as (typeof JOB_SUBCATEGORIES)[number],
        answer: input.answer,
        answeredBy: input.by,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: handymanAbilities.id });
    if (!created) return;
    subjectId = created.id;
  }
  // Each change is its own event: the key counts the changes before it.
  const [changes] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, subjectId!),
        eq(events.type, 'handyman.ability_answered'),
      ),
    );
  await appendEvent(scope, {
    type: 'handyman.ability_answered',
    actor: input.actor,
    subjectId: subjectId!,
    payload: {
      partyId: input.partyId,
      subcategory: input.subcategory as (typeof JOB_SUBCATEGORIES)[number],
      answer: input.answer,
      by: input.by,
    },
    idempotencyKey: `handyman.ability_answered:${subjectId}:${changes?.n ?? 0}`,
    occurredAt: now,
    partyId: input.partyId,
  });
}

/**
 * Whether a handyman covers a job. One who has answered anything is matched on his answers: a yes
 * for every sub-category the job's lines need, and his ticks only for a skill no sub-category
 * covers (Other); the old Other tick no longer stands in for a trade added since. One who has
 * answered nothing is matched on his ticks, as before.
 */
export function coversNeeds(
  needs: Pick<JobNeeds, 'skills' | 'quoteSkills' | 'subcategories' | 'subcategorySkills'>,
  held: readonly string[],
  answers: AbilityAnswers | undefined,
): boolean {
  if (!answers || answers.size === 0)
    return needs.skills.every((skill) => holdsNeededSkill(needs, held, skill));
  const covered = new Set(needs.subcategorySkills);
  return (
    needs.skills.every((skill) => covered.has(skill) || held.includes(skill)) &&
    needs.subcategories.every((key) => answers.get(key) === 'yes')
  );
}
