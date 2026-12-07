/**
 * How the quote is set out for this customer (the handoff's section 5): what leads the price card,
 * and the concerns it answers. The directives are the API's (`quote.presentation`), kept when the
 * quote was drafted; the page only follows them.
 *
 * Presentation is words and order, never money. Nothing here reads or changes a price, a line, a
 * term or the days on offer, and every claim is one the page can stand behind: a proof line is the
 * business's own words from its settings and is left out when it has set none.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { pounds } from '../format';
import { longDay, tierNamed, type Quote, type Tier } from './choice';
import type { ExpressChoice } from './useExpressChoice';

type Concern = Quote['presentation']['concernAnswers'][number];

interface Facts {
  jobs: number;
  nearbyDays: string[];
  includesMaterials: boolean;
  hasMaterials: boolean;
  /** The first day on offer, and whether the work fits one part of a day. */
  soonest: string | null;
  /** The first day on offer in any way to book, Priority's included. */
  earliest: string | null;
  oneVisit: boolean;
}

export function presentationFacts(
  lines: Quote['lines'],
  availability: ExpressChoice['availability'],
): Facts | null {
  if (!availability) return null;
  const allDays = availability.tiers.length
    ? availability.tiers.flatMap((tier) => tier.days)
    : availability.dates;
  const days = availability.tiers.length
    ? availability.tiers.filter((tier) => !tier.premiumPence).flatMap((tier) => tier.days)
    : availability.dates;
  return {
    jobs: lines.filter((line) => !line.serviceOption && line.giftListPricePence === undefined).length,
    soonest: days.map((day) => day.day).sort()[0] ?? null,
    earliest: allDays.map((day) => day.day).sort()[0] ?? null,
    oneVisit: allDays.length > 0 && allDays.every((day) => !day.slots.includes('full_day')),
    nearbyDays: tierNamed(availability.tiers, 'flex')?.days.map((day) => day.day) ?? [],
    includesMaterials: lines.some((line) => line.includesMaterials),
    hasMaterials: lines.some((line) => line.materials?.length),
  };
}

/**
 * The customer's own deadline and the business's finished work nearby, above the price: both are
 * read from this link's record (`view.context`) and each is left out when the record has none. The
 * deadline is quoted back as they wrote it; the page compares it with a day only when the job gave a
 * date, and never promises one.
 */
export function ContextNotes({
  view,
  quote,
  facts,
}: {
  view: QuotePageView;
  quote: Quote;
  facts: Facts | null;
}) {
  const deadline = view.context?.deadline;
  const localProof = view.context?.localProof;
  if (!deadline && !localProof) return null;
  // A quote that leads with timing already lists the soonest day just below.
  const soonest = quote.presentation.leadWith === 'timing' ? null : (facts?.earliest ?? null);
  const beforeDate = deadline?.byDate && soonest && soonest <= deadline.byDate;
  return (
    <div className="ex-lead" data-testid="context-notes">
      {deadline && (
        <>
          <strong>You told us</strong>
          <p className="ex-lead-words">{`“${deadline.label}”`}</p>
          {soonest && (
            <ul>
              <li>
                <Check size={14} strokeWidth={3} aria-hidden="true" />
                <span>
                  {`Soonest day on offer: ${longDay(soonest)}`}
                  {beforeDate ? ', before your date' : ''}
                </span>
              </li>
            </ul>
          )}
        </>
      )}
      {localProof && (
        <ul>
          <li>
            <Check size={14} strokeWidth={3} aria-hidden="true" />
            <span>{`We’ve finished ${localProof.jobs}+ jobs in ${localProof.district}`}</span>
          </li>
        </ul>
      )}
    </div>
  );
}

/** What leads the price card, above the price. Nothing for the standard order. */
export function PresentationLead({
  view,
  quote,
  tiers,
  facts,
}: {
  view: QuotePageView;
  quote: Quote;
  tiers: readonly Tier[];
  facts: Facts | null;
}) {
  const who = view.handymanName ?? 'we';
  const flex = tierNamed(tiers, 'flex');
  const priority = tierNamed(tiers, 'priority');
  const lead: { title: string; points: string[] } | null =
    quote.presentation.leadWith === 'timing'
      ? {
          title: view.handymanName ? `When ${who} can come` : 'When we can come',
          points: [
            ...(facts?.soonest ? [`Soonest: ${longDay(facts.soonest)}`] : []),
            ...(facts?.nearbyDays.length && flex
              ? [`Days ${who} is nearby: from ${pounds(flex.totalPence)}`]
              : []),
            ...(priority ? [`Need it sooner? Priority, ${pounds(priority.totalPence)}`] : []),
          ],
        }
      : quote.presentation.leadWith === 'scope_certainty'
        ? {
            title: 'Your price is fixed',
            points: ['A fixed price for the work listed', 'If we find more, we ask before doing it'],
          }
        : quote.presentation.leadWith === 'inclusions'
          ? {
              title: 'What’s included',
              points: [
                ...(facts && facts.jobs >= 2 && facts.oneVisit
                  ? [`All ${facts.jobs} jobs in one visit`]
                  : []),
                ...(facts?.includesMaterials ? ['The materials named on your jobs'] : []),
                ...(quote.vatPence > 0 ? ['VAT'] : []),
              ],
            }
          : null;
  if (!lead || lead.points.length === 0) return null;
  return (
    <div className="ex-lead">
      <strong>{lead.title}</strong>
      <ul>
        {lead.points.map((point) => (
          <li key={point}>
            <Check size={14} strokeWidth={3} aria-hidden="true" />
            <span>{point}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The answer to one concern, or null when the page has nothing true to say about it. */
function answerTo(concern: Concern, view: QuotePageView, facts: Facts | null) {
  switch (concern) {
    case 'scope_certainty':
      return {
        title: 'Your price is fixed',
        text: 'A fixed price for the work listed. If we find more, we ask before doing it.',
      };
    case 'disruption':
      return facts && facts.jobs >= 2 && facts.oneVisit
        ? { title: 'One visit', text: `All ${facts.jobs} jobs are done in one visit.` }
        : null;
    case 'timing':
      return facts?.soonest
        ? { title: 'When we can come', text: `The soonest date is ${longDay(facts.soonest)}.` }
        : null;
    case 'vetting': {
      const words = view.proof?.vetting ?? view.trust?.identity;
      return words ? { title: 'Who’s coming', text: words } : null;
    }
    case 'invoice_records':
      return view.proof?.invoice_records
        ? { title: 'For your records', text: view.proof.invoice_records }
        : null;
    case 'proof_of_work':
      return view.proof?.proof_of_work
        ? { title: 'Proof of the work', text: view.proof.proof_of_work }
        : null;
    case 'materials':
      return facts?.hasMaterials
        ? { title: 'Materials', text: 'The materials we supply are listed under each job.' }
        : null;
    default:
      return null;
  }
}

/** The concerns answered under the jobs: the first two asked for, the proof asked for, and the payer note. */
export function PresentationAnswers({
  view,
  quote,
  facts,
}: {
  view: QuotePageView;
  quote: Quote;
  facts: Facts | null;
}) {
  const [shared, setShared] = useState(false);
  const asked: Concern[] = [
    ...quote.presentation.concernAnswers.slice(0, 2),
    ...quote.presentation.showProof,
  ];
  const answers = [...new Set(asked)]
    .map((concern) => answerTo(concern, view, facts))
    .filter((answer): answer is { title: string; text: string } => answer !== null);
  const payer = quote.presentation.payerNote !== 'none';
  if (!answers.length && !payer) return null;
  const share = async () => {
    const url = window.location.href.split('?')[0]!;
    try {
      if (navigator.share) await navigator.share({ title: view.jobTitle, url });
      else await navigator.clipboard.writeText(url);
      setShared(true);
    } catch {
      // Sharing was dismissed or is not allowed here: the link is still in the address bar.
    }
  };
  return (
    <div className="ex-answers">
      {answers.map((answer) => (
        <div key={answer.title} className="ex-answer">
          <b>{answer.title}</b>
          {answer.text}
        </div>
      ))}
      {payer && (
        <div className="ex-answer">
          <b>Sending this to the person paying?</b>
          <button type="button" className="ex-textbtn" onClick={() => void share()}>
            {shared ? 'Link ready to send' : 'Share this quote'}
          </button>
        </div>
      )}
    </div>
  );
}
