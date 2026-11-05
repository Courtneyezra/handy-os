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

type Concern = Quote['presentation']['concernAnswers'][number];

interface Facts {
  jobs: number;
  /** The first day on offer, and whether the work fits one part of a day. */
  soonest: string | null;
  oneVisit: boolean;
}

function factsOf(view: QuotePageView, quote: Quote): Facts {
  // Priority's day is sooner, at a premium: "soonest" is the first day at the standard price or less.
  const days = [
    ...quote.dateTiers.filter((tier) => !tier.premiumPence).flatMap((tier) => tier.days),
    ...view.dates,
  ];
  const sorted = days.map((d) => d.day).sort();
  return {
    jobs: quote.lines.filter((line) => !line.serviceOption && line.giftListPricePence === undefined).length,
    soonest: sorted[0] ?? null,
    oneVisit: days.length > 0 && days.every((d) => !d.slots.includes('full_day')),
  };
}

/** What leads the price card, above the price. Nothing for the standard order. */
export function PresentationLead({
  view,
  quote,
  tiers,
}: {
  view: QuotePageView;
  quote: Quote;
  tiers: readonly Tier[];
}) {
  const facts = factsOf(view, quote);
  const who = view.handymanName ?? 'we';
  const flex = tierNamed(tiers, 'flex');
  const priority = tierNamed(tiers, 'priority');
  const lead: { title: string; points: string[] } | null =
    quote.presentation.leadWith === 'timing'
      ? {
          title: view.handymanName ? `When ${who} can come` : 'When we can come',
          points: [
            ...(facts.soonest ? [`Soonest: ${longDay(facts.soonest)}`] : []),
            ...(flex?.days.length ? [`Days ${who} is nearby: from ${pounds(flex.totalPence)}`] : []),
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
                ...(facts.jobs >= 2 && facts.oneVisit ? [`All ${facts.jobs} jobs in one visit`] : []),
                ...(quote.lines.some((line) => line.includesMaterials)
                  ? ['The materials named on your jobs']
                  : []),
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
function answerTo(concern: Concern, view: QuotePageView, quote: Quote, facts: Facts) {
  switch (concern) {
    case 'scope_certainty':
      return {
        title: 'Your price is fixed',
        text: 'A fixed price for the work listed. If we find more, we ask before doing it.',
      };
    case 'disruption':
      return facts.jobs >= 2 && facts.oneVisit
        ? { title: 'One visit', text: `All ${facts.jobs} jobs are done in one visit.` }
        : null;
    case 'timing':
      return facts.soonest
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
      return quote.lines.some((line) => line.materials?.length)
        ? { title: 'Materials', text: 'The materials we supply are listed under each job.' }
        : null;
    default:
      return null;
  }
}

/** The concerns answered under the jobs: the first two asked for, the proof asked for, and the payer note. */
export function PresentationAnswers({ view, quote }: { view: QuotePageView; quote: Quote }) {
  const [shared, setShared] = useState(false);
  const facts = factsOf(view, quote);
  const asked: Concern[] = [
    ...quote.presentation.concernAnswers.slice(0, 2),
    ...quote.presentation.showProof,
  ];
  const answers = [...new Set(asked)]
    .map((concern) => answerTo(concern, view, quote, facts))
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
