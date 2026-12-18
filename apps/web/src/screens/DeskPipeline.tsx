/**
 * The Pipeline tab of Ben's screen: every live job from first contact to booked, and a call with no
 * job yet, as a Board or a Flow. Both draw the same cards (`deskHome.pipeline`), which the API has
 * already placed. A job moves when its work moves, so nothing here is dragged. A job carries its
 * Priority marker (ruling 284) and its keep-an-eye badge (ruling 251) here, from the list of every
 * open job, since that list's own page folded into this one.
 */
import {
  PIPELINE_PLACES,
  routeOpenTo,
  type DeskHomeView,
  type DeskJobCard,
  type PipelineCard,
  type PipelinePlace,
  type PipelineStanding,
  type UnassignedReason,
} from '@handy-os/contracts';
import { useState } from 'react';
import { useRoute } from '../api/hooks';
import { dayWords, spanLabel, wordsOf } from '../lib/format';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Failed, Loading } from '../ui/states';
import { COMPLETION_CHECK_LABELS } from './CompletionCheck';
import { EXCEPTION_KIND_WORDS } from './DeskExceptions';
import './desk-pipeline.css';

type PipelineDesign = 'board' | 'flow';
const DESIGN_KEY = 'hs-desk-pipeline';

const PLACE_WORDS: Record<PipelinePlace, string> = {
  calls: 'Calls in',
  messages: 'Messages in',
  chatting: 'Handy chatting',
  pricing: 'Being priced',
  sent: 'Quote sent',
  paid: 'Paid',
  booked: 'Booked',
  on_hold: 'On hold',
};

const STANDING_WORDS: Record<PipelineStanding, string> = {
  ringing: 'Ringing now',
  on_call: 'On a call now',
  missed_call: 'Missed call',
  call_ended: 'Call ended',
  first_message: 'No answer yet',
  desk_replying: 'Waiting for a reply',
  customer_turn: 'Waiting on the customer',
  person_has_chat: 'A person has the chat',
  working_out: 'Being worked out',
  quote_drafted: 'Quote drafted, not sent',
  quote_sent: 'Not accepted yet',
  needs_handyman: 'Waiting for a handyman',
  needs_day: 'Waiting for a day',
  booked: 'Booked',
  on_the_way: 'On the way',
  on_site: 'On site',
  checking: 'Finished, being checked',
};

const UNASSIGNED_WORDS: Record<UnassignedReason, string> = {
  offers_ran_out: 'Offers ran out',
  nobody_to_offer: 'Nobody to give it to',
  offers_expired: 'Offers ran out',
  awaiting_handyman_days: 'Waiting for working days',
  unclaimed: 'Nobody picked it up',
  unclaimed_priority: 'Priority, nobody picked it up',
  no_offers: 'Nobody picked it up',
  ben_owns: 'Yours to place',
  dropped_claim: 'Handed back',
  night_visit: 'Night make-safe visit, nobody took it',
};

/** Why a held card stopped, in words: never the reason's code. */
function holdWords({ kind, reason, check }: NonNullable<PipelineCard['hold']>): string {
  if (check) return COMPLETION_CHECK_LABELS[check];
  if (kind === 'unassigned' && reason && reason in UNASSIGNED_WORDS)
    return UNASSIGNED_WORDS[reason as UnassignedReason];
  if (kind === 'held' && reason) return wordsOf(reason);
  if (kind === 'escalation' && (reason === 'complaint' || reason === 'refund'))
    return EXCEPTION_KIND_WORDS[reason].label;
  return EXCEPTION_KIND_WORDS[kind].label;
}

const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'all day', evening: 'evening' } as const;
const LIVE: ReadonlySet<PipelineStanding> = new Set(['ringing', 'on_call', 'on_the_way', 'on_site']);

/** The one line under a card's title. */
function lineOf(card: PipelineCard): string {
  if (card.hold) return holdWords(card.hold);
  const standing = STANDING_WORDS[card.standing];
  if (card.place !== 'booked') return card.holder ? `${standing} · ${card.holder}` : standing;
  const day = card.standing === 'booked' ? card.bookedDay : null;
  const when = day
    ? [dayWords(new Date(`${day}T12:00:00Z`)), card.slot ? SLOT_WORDS[card.slot] : null]
        .filter(Boolean)
        .join(', ')
    : standing;
  if (!card.holder) return when;
  return `${card.holder}, ${day ? when : when.toLowerCase()}`;
}

function useDesign(): [PipelineDesign, (next: PipelineDesign) => void] {
  const [design, setDesign] = useState<PipelineDesign>(() => {
    try {
      return localStorage.getItem(DESIGN_KEY) === 'flow' ? 'flow' : 'board';
    } catch {
      return 'board';
    }
  });
  const choose = (next: PipelineDesign) => {
    setDesign(next);
    try {
      localStorage.setItem(DESIGN_KEY, next);
    } catch {
      // Storage is refused in some private modes: the choice then lasts for this visit.
    }
  };
  return [design, choose];
}

type Open = (card: PipelineCard) => void;
/** What marks a job for Ben, by the job's id. */
type Marks = ReadonlyMap<string, string[]>;

const marksOf = (job: DeskJobCard): string[] => [
  ...(job.customerTimeframe?.urgency === 'urgent' ? ['Priority'] : []),
  ...(job.keepAnEye ? [`Keep an eye: ${job.keepAnEye.join(', ')}`] : []),
];

function Tile({ card, marks, now, onOpen }: { card: PipelineCard; marks: Marks; now: Date; onOpen: Open }) {
  const dot = card.hold ? ' hb-dot-warn' : LIVE.has(card.standing) ? ' hb-dot-ok' : ' hb-dot-ring';
  const foot = [card.since ? spanLabel(new Date(card.since), now) : null, card.district].filter(Boolean);
  const marked = (card.jobId && marks.get(card.jobId)) || [];
  return (
    <li>
      <button type="button" className="dpl-tile" onClick={() => onOpen(card)}>
        <span className={`hb-dot${dot}`} aria-hidden="true" />
        <span className="dpl-title" title={card.title}>
          {card.title}
        </span>
        <span className="dpl-line">{lineOf(card)}</span>
        {marked.length > 0 && <span className="dpl-marks">{marked.join(' · ')}</span>}
        {foot.length > 0 && <span className="hb-mono dpl-foot">{foot.join(' · ')}</span>}
      </button>
    </li>
  );
}

interface Drawn {
  by: Record<PipelinePlace, PipelineCard[]>;
  marks: Marks;
  now: Date;
  onOpen: Open;
}

function Group({ place, by, marks, now, onOpen }: Drawn & { place: PipelinePlace }) {
  const cards = by[place];
  return (
    <section className={`dpl-group${place === 'on_hold' ? ' dpl-hold' : ''}`} aria-label={PLACE_WORDS[place]}>
      <h2>
        <span>{PLACE_WORDS[place]}</span> <span className="hb-mono">{cards.length}</span>
      </h2>
      {cards.length > 0 && (
        <ul>
          {cards.map((card) => (
            <Tile key={card.key} card={card} marks={marks} now={now} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}

const ALONG = PIPELINE_PLACES.filter((place) => place !== 'on_hold');

function Board(drawn: Drawn) {
  return (
    <div className="dpl-board">
      <Group {...drawn} place="on_hold" />
      <div className="dpl-columns">
        {ALONG.map((place) => (
          <Group {...drawn} key={place} place={place} />
        ))}
      </div>
    </div>
  );
}

/** A pipe's width in pixels: it grows with its jobs, and stops growing before it swallows a circle. */
const pipeWidth = (jobs: number): number => Math.min(4 + jobs * 3, 28);

/** Where each circle's centre sits: across in thousandths of the drawing's width, down in pixels. */
const AT: Record<PipelinePlace, [number, number]> = {
  calls: [70, 48],
  messages: [70, 192],
  chatting: [235, 120],
  pricing: [390, 120],
  sent: [545, 120],
  paid: [700, 120],
  booked: [880, 120],
  on_hold: [467, 244],
};
const HEIGHT = 300;
/** Just below the name under a circle in the middle row, so the loop never crosses the words. */
const UNDER_NAME = 182;
/** Each pipe, from one place to the next, as wide as the jobs of the place named. */
const PIPES: [from: PipelinePlace, to: PipelinePlace, counted: PipelinePlace][] = [
  ['calls', 'chatting', 'calls'],
  ['messages', 'chatting', 'messages'],
  ['chatting', 'pricing', 'pricing'],
  ['pricing', 'sent', 'sent'],
  ['sent', 'paid', 'paid'],
  ['paid', 'booked', 'booked'],
];

function path(from: PipelinePlace, to: PipelinePlace): string {
  const [x1, y1] = AT[from];
  const [x2, y2] = AT[to];
  const middle = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`;
}

/** The side loop: out of Handy chatting, through On hold, back in at Paid. */
function loop(): string {
  const [x1] = AT.chatting;
  const [x, y] = AT.on_hold;
  const [x2] = AT.paid;
  return `M ${x1} ${UNDER_NAME} C ${x1} ${y}, ${x1} ${y}, ${x} ${y} C ${x2} ${y}, ${x2} ${y}, ${x2} ${UNDER_NAME}`;
}

function Flow({ narrow, ...drawn }: Drawn & { narrow: boolean }) {
  const [chosen, setChosen] = useState<PipelinePlace>('chatting');
  const { by, marks, now, onOpen } = drawn;
  const circle = (place: PipelinePlace, index: number) => (
    <li
      key={place}
      className={place === 'on_hold' ? 'dpl-hold' : undefined}
      style={narrow ? undefined : { left: `${AT[place][0] / 10}%`, top: AT[place][1] }}
    >
      {/* Down a phone a pipe hangs above each circle it runs into. Calls and messages both run into
          chatting, so no pipe joins those two. */}
      {narrow && index >= ALONG.indexOf('chatting') && place !== 'on_hold' && (
        <span
          className="dpl-drop"
          aria-hidden="true"
          style={{
            width: pipeWidth(place === 'chatting' ? by.calls.length + by.messages.length : by[place].length),
          }}
        />
      )}
      <button type="button" aria-pressed={chosen === place} onClick={() => setChosen(place)}>
        <span className="dpl-count">{by[place].length}</span>
        <span className="dpl-name">{PLACE_WORDS[place]}</span>
      </button>
    </li>
  );
  return (
    <div className="dpl-flow">
      <div className="dpl-pipes" style={narrow ? undefined : { height: HEIGHT }}>
        {!narrow && (
          <svg viewBox={`0 0 1000 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
            {PIPES.map(([from, to, counted]) => (
              <path
                key={from}
                className="dpl-pipe"
                data-from={from}
                d={path(from, to)}
                strokeWidth={pipeWidth(by[counted].length)}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <path className="dpl-loop" d={loop()} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        <ol aria-label="Places">{PIPELINE_PLACES.map(circle)}</ol>
      </div>
      <section className="dpl-listed" aria-label={PLACE_WORDS[chosen]}>
        <h2>
          <span>{PLACE_WORDS[chosen]}</span> <span className="hb-mono">{by[chosen].length}</span>
        </h2>
        {by[chosen].length > 0 ? (
          <ul>
            {by[chosen].map((card) => (
              <Tile key={card.key} card={card} marks={marks} now={now} onOpen={onOpen} />
            ))}
          </ul>
        ) : (
          <p className="dpl-none">Nothing is here now.</p>
        )}
      </section>
    </div>
  );
}

export function DeskPipeline({
  home,
  now,
  onOpen,
}: {
  home: { data?: DeskHomeView; isError: boolean; refetch: () => unknown };
  now: Date;
  onOpen: Open;
}) {
  const [design, choose] = useDesign();
  // The same width at which the rest of the screen turns to one column (ruling 98).
  const narrow = useMediaQuery('(max-width: 899.98px)');
  const by = Object.fromEntries(
    PIPELINE_PLACES.map((place) => [place, home.data?.pipeline.filter((card) => card.place === place) ?? []]),
  ) as Drawn['by'];
  const me = useRoute('me');
  const jobs = useRoute('deskJobs', undefined, {
    enabled: routeOpenTo('deskJobs', me.data?.capabilities ?? []),
  });
  const marks: Marks = new Map((jobs.data?.jobs ?? []).map((job) => [job.jobId, marksOf(job)]));
  return (
    <div className="dpl">
      <div className="dpl-switch" role="group" aria-label="Design">
        {(['board', 'flow'] as const).map((name) => (
          <button key={name} type="button" aria-pressed={design === name} onClick={() => choose(name)}>
            {wordsOf(name)}
          </button>
        ))}
      </div>
      {!home.data ? (
        home.isError ? (
          <Failed what="the pipeline" onRetry={() => void home.refetch()} />
        ) : (
          <Loading label="Loading the pipeline" />
        )
      ) : design === 'board' ? (
        <Board by={by} marks={marks} now={now} onOpen={onOpen} />
      ) : (
        <Flow by={by} marks={marks} now={now} onOpen={onOpen} narrow={narrow} />
      )}
    </div>
  );
}
