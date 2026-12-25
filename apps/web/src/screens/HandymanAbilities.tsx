/**
 * What I can do: every sub-category of work with his own yes or no. A job is offered to him only if
 * he has said yes to all the work in it, so each answer is his word that he can do it. Nothing is
 * answered until he taps.
 */
import { JOB_CATEGORIES, subcategoriesOf, type HandymanAbilitiesView } from '@handy-os/contracts';
import { Card } from '@handy-os/ui';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { CardsSkeleton } from '../ui/skeleton';
import { Failed } from '../ui/states';
import { tradeWords } from './handymanWords';

/** How many of the sub-categories he has not answered yet. */
export const unansweredCount = (view: HandymanAbilitiesView): number =>
  view.abilities.filter((ability) => ability.answer === null).length;

export function HandymanAbilities() {
  const view = useRoute('handymanAbilities', undefined);
  const answer = usePost('handymanAbilityAnswer', {}, ['handymanAbilities', 'deskHandymen']);
  if (view.isPending) return <CardsSkeleton label="Loading what you can do" />;
  if (view.isError) return <Failed what="what you can do" onRetry={() => void view.refetch()} />;
  const given = new Map(view.data.abilities.map((ability) => [ability.subcategory, ability.answer]));
  const left = unansweredCount(view.data);
  return (
    <div className="hs-stack">
      <Link href="/me">Back to Me</Link>
      <PageTitle
        title="What I can do"
        about="Say yes only to work you are sure you can do. Handy offers you a job only if you said yes to all of it."
      />
      <Muted>{left ? `${left} still to answer.` : 'You have answered everything.'}</Muted>
      {answer.isError && <p role="alert">That was not saved. Try again.</p>}
      {JOB_CATEGORIES.filter((category) => subcategoriesOf(category).length).map((category) => (
        <Section key={category} title={tradeWords(category.replace(/_minor$/, ''))}>
          <Card>
            <ul className="hs-stack">
              {subcategoriesOf(category).map((entry) => {
                const current = given.get(entry.key) ?? null;
                return (
                  <li key={entry.key} className="hs-row">
                    <span id={`ability-${entry.key}`}>{entry.label}</span>
                    <span
                      role="group"
                      aria-labelledby={`ability-${entry.key}`}
                      style={{ marginLeft: 'auto' }}
                    >
                      {(['yes', 'no'] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={current === value}
                          disabled={answer.isPending}
                          onClick={() => answer.mutate({ subcategory: entry.key, answer: value })}
                        >
                          {value === 'yes' ? 'Yes' : 'No'}
                        </button>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Card>
        </Section>
      ))}
    </div>
  );
}
