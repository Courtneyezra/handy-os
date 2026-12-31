import { BandFrame, PillButton, type HeadlineProps } from '@handy-os/ui';
import { useState } from 'react';
import './desk.css';
import { Fields } from './parts';
import {
  OVERSEE_FILTER_LABELS,
  OVERSEE_FILTERS,
  overseeCards,
  overseeCounts,
  type OverseeFilter,
} from './oversee';
import type { OverseeLoop, OverseeWork, ScreenView } from '@handy-os/contracts';
import { OverseeWorkPanel, rememberJob } from './OverseeWorkPanel';
import { OverseeLoopPanel } from './OverseeLoopPanel';

const BAND: HeadlineProps = {
  label: 'Desk · Oversee',
  lead: 'Everything Handy has promised,',
  accent: 'and who has it.',
  sub: 'Every live job’s commitments: who holds each one, when it is due and what closes it.',
};

const STATE_WORD = { open: 'Open', held: 'Taken', waiting: 'Waiting', closed: 'Closed' } as const;

/**
 * Desk Oversee: every commitment of the business with its holder, due time, next step and closing
 * proof, under four filters. Cards sit in two columns and fall to one on a phone.
 */
export function OverseeScreen({
  view,
  work,
  loop,
  initial = 'all',
}: {
  view: ScreenView;
  work?: OverseeWork;
  loop?: OverseeLoop;
  initial?: OverseeFilter;
}) {
  const [tab, setTab] = useState<'work' | 'commitments' | 'loop'>(work ? 'work' : 'commitments');
  const [filter, setFilter] = useState<OverseeFilter>(initial);
  const counts = overseeCounts(view);
  const cards = overseeCards(view, filter);
  return (
    <div className="r15d-frame" data-screen="desk-oversee">
      <BandFrame headline={BAND}>
        <div className="r15d-main">
          {work ? (
            <div className="r15d-filters" role="group" aria-label="Oversee view">
              <PillButton ghost={tab !== 'work'} pressed={tab === 'work'} onClick={() => setTab('work')}>
                Work by skill
              </PillButton>
              <PillButton
                ghost={tab !== 'commitments'}
                pressed={tab === 'commitments'}
                onClick={() => setTab('commitments')}
              >
                Commitments
              </PillButton>
              {loop ? (
                <PillButton ghost={tab !== 'loop'} pressed={tab === 'loop'} onClick={() => setTab('loop')}>
                  Loop
                </PillButton>
              ) : null}
            </div>
          ) : null}
          {loop && tab === 'loop' ? (
            <OverseeLoopPanel
              loop={loop}
              onOpenJob={(id) => {
                rememberJob(id);
                setTab('work');
              }}
            />
          ) : null}
          {work && tab === 'work' ? <OverseeWorkPanel work={work} /> : null}
          {tab === 'commitments' ? (
            <>
              <div className="r15d-filters" role="group" aria-label="Filter commitments">
                {OVERSEE_FILTERS.map((name) => (
                  <PillButton
                    key={name}
                    ghost={filter !== name}
                    pressed={filter === name}
                    onClick={() => setFilter(name)}
                  >
                    {`${OVERSEE_FILTER_LABELS[name]} ${counts[name]}`}
                  </PillButton>
                ))}
              </div>
              {cards.length ? (
                <ul className="r15d-subjects r15d-oversee" aria-label="Commitments">
                  {cards.map((o) => (
                    <li key={o.id} className="bk-card r15d-card" aria-label={o.title}>
                      <div className="r15d-head">
                        <div>
                          <div className="bk-eyebrow">{o.kindLabel}</div>
                          <h2 className="bk-title">{o.title}</h2>
                        </div>
                        <span className={`r15d-state r15d-state-${o.state}`}>{STATE_WORD[o.state]}</span>
                      </div>
                      <Fields o={o} />
                    </li>
                  ))}
                </ul>
              ) : (
                <section className="bk-card r15d-card" aria-label="Nothing here">
                  <h2 className="bk-title">Nothing here</h2>
                  <p className="r15d-meta">No commitment is under this filter.</p>
                </section>
              )}
            </>
          ) : null}
        </div>
      </BandFrame>
    </div>
  );
}
