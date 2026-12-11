/**
 * Ben's one screen, in three views: the cards, the pipeline of every live job (`DeskPipeline`) and
 * the team (`DeskTeam`). A job pressed on the pipeline or in the team opens its card among the cards.
 *
 * In the cards view, a pile of cards in the middle, one at a time; the team to the left; to the right
 * Activity: what waits on him, what moves without him, the notes that need nothing from him and what
 * happened lately, under tabs he can sort (HAO-269). One customer's cards fold into one stack,
 * whatever jobs and conversations they are about (the founder's instruction of 23 Nov 2026). With no
 * card up, the stage holds the morning brief. Narrower than 900px it is one column at a time
 * (ruling 98).
 *
 * It reads `deskExceptions` and `deskHome` and decides nothing itself: every button is an action the
 * API already offers, through the card that carries it (`ExceptionCard`).
 *
 * The layout is adapted from Infinitary (src/renderer/src/features/shell and features/stage).
 * Copyright (c) 2026 Infinitary Labs, Inc. MIT License: apps/web/public/third-party-notices.txt.
 */
import { routeOpenTo, type PipelineCard } from '@handy-os/contracts';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { quoteAt, quotePath } from '../lib/deskQuote';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Failed, Loading } from '../ui/states';
import {
  AsideButton,
  Chip,
  ConversationSide,
  conversationOf,
  DeskCard,
  NeedCard,
  type DeskCardTarget,
} from './DeskCard';
import type { WriteAsk } from './ChatWriter';
import { SettingsToCosign } from './DeskExceptions';
import type { Opens } from './activityRows';
import { SpamCheck } from './SpamCheck';
import { DeskPipeline } from './DeskPipeline';
import { DeskQuoteCard } from './DeskQuoteCard';
import { ActivityPanel, TeamPanel, workingThisWeek } from './DeskRails';
import { plural } from '../lib/format';
import { arrivalsOf, pileAndNotes, stackTitle } from './deskStacks';
import { Brief, Pile } from './DeskStage';
import { DeskTeam } from './DeskTeam';
import { DeskWhoFor } from './DeskWhoFor';
import { useDeskPile, type PileCard } from './useDeskPile';

export { stacksOf } from './deskStacks';

/** No customer's key can be this: theirs are ids, or start with what they name. */
const SETTINGS = 'settings';
const SPAM = 'spam_check';

/** One column at a time below this width (ruling 98). */
const NARROW = '(max-width: 899.98px)';

type PanelName = 'activity' | 'team';

export function DeskOverview() {
  const now = useNow();
  const me = useRoute('me');
  const home = useRoute('deskHome', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const proposals = useRoute('settingProposals', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const tagged = useRoute('deskSpamTags', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const capabilities = me.data?.capabilities ?? [];
  const canManage = capabilities.includes('business.manage');
  const canDecide = routeOpenTo('deskTakeThread', capabilities);

  const narrow = useMediaQuery(NARROW);
  const [location, go] = useLocation();
  const pipeline = location === '/desk/pipeline';
  const team = /^\/desk\/team(?:\/([^/]+))?$/.exec(location);
  // The quote card is held in the address, so the top bar, a job's card and All jobs all open it.
  const quoting = routeOpenTo('deskManualQuote', capabilities) ? quoteAt(location) : null;
  const quotingJob = quoting && quoting !== 'who' ? quoting.jobId : null;
  // The job Ben has just started from New quote, whose card opens ready for its first line.
  const [started, setStarted] = useState<string | null>(null);
  const leaveQuote = () => {
    if (quoting) go('/desk');
  };
  // What he opened over the pile: a card of its own, or every spam tag.
  const [note, setNote] = useState<DeskCardTarget | Extract<Opens, { kind: 'tags' }> | null>(null);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [talking, setTalking] = useState(false);
  // A card's button opened the chat: on whose, which may be an older card's job, and for which card.
  const [write, setWrite] = useState<(WriteAsk & { key: string; n: number }) | null>(null);
  const focusRef = useRef(false);
  const [focusToken, setFocusToken] = useState(0);
  const focus = { ref: focusRef, token: focusToken };

  const { cards: stacks, notes } = pileAndNotes(queue.data?.items ?? []);
  const forBen = proposals.data?.proposals.filter((proposal) => proposal.signer === 'ben') ?? [];
  const settings: PileCard | null = forBen.length
    ? {
        key: SETTINGS,
        arrivals: Object.fromEntries(forBen.map((one) => [one.id, 0])),
        title: 'Settings to co-sign',
      }
    : null;
  const unchecked = tagged.data?.tags.filter((tag) => tag.status === 'tagged') ?? [];
  const spam: PileCard | null = unchecked.length
    ? {
        key: SPAM,
        arrivals: Object.fromEntries(unchecked.map((tag) => [tag.id, 0])),
        title: 'Spam to check',
      }
    : null;
  // Every read settles before the pile is first laid, so neither card arrives as a new one.
  const cards: PileCard[] | undefined =
    queue.data && !proposals.isPending && !tagged.isPending
      ? [
          ...(settings ? [settings] : []),
          ...(spam ? [spam] : []),
          ...stacks.map((stack) => ({
            key: stack.key,
            arrivals: arrivalsOf(stack.items),
            title: stackTitle(stack.items),
          })),
        ]
      : undefined;
  const showing = !pipeline && !team && !quoting && !note && !(narrow && panel);
  const pile = useDeskPile(cards, showing);
  const top = pile.current;
  const stack = stacks.find((one) => one.key === top?.key);
  // A note he opened keeps its place when something to decide arrives for the same customer.
  const noteStack =
    note?.kind === 'note' ? [...stacks, ...notes].find((one) => one.key === note.key) : undefined;
  const talk = note ? conversationOf(noteStack) : top && !top.gone ? conversationOf(stack) : null;
  const shown = note ? (note.kind === 'note' ? note.key : undefined) : top?.key;
  const ready = write && write.key === shown ? write : null;
  const beside = talking && !quoting ? (ready ?? talk) : null;
  const shut = () => {
    setTalking(false);
    setWrite(null);
  };
  useEffect(() => {
    if (quoteAt(location)) setPanel(null);
  }, [location]);

  const asked = () => {
    focusRef.current = true;
    setFocusToken((token) => token + 1);
    setPanel(null);
  };
  const openNote = (target: NonNullable<typeof note>) => {
    asked();
    leaveQuote();
    setNote(target);
  };
  const openCard = (key: string) => {
    asked();
    leaveQuote();
    setNote(null);
    if (key !== top?.key) shut();
    pile.show(key);
  };
  const openRow = (opens: Opens) => {
    if (opens.kind === 'card') openCard(opens.key);
    else {
      if (opens.kind === 'note' || opens.kind === 'tags') shut();
      openNote(opens);
    }
  };
  // The card that holds the job up, or else asks about it; without one, the job's or the caller's own.
  const openFromPipeline = (pressed: PipelineCard) => {
    const asking = stacks.find((one) => one.items.some((item) => item.id === pressed.exceptionId));
    if (asking) openCard(asking.key);
    else if (pressed.jobId) openNote({ kind: 'job', jobId: pressed.jobId });
    else if (pressed.callerPartyId) openNote({ kind: 'customer', partyId: pressed.callerPartyId });
    else return;
    go('/desk');
  };
  const openFromTeam = (jobId: string, exceptionId?: string) => {
    const asking = stacks.find((one) => one.items.some((item) => item.id === exceptionId));
    if (asking) openCard(asking.key);
    else openNote({ kind: 'job', jobId });
    go('/desk');
  };
  const openHandyman = (partyId: string) => {
    setPanel(null);
    go(`/desk/team/${partyId}`);
  };

  useEffect(() => {
    // Escape shuts what lies over the card, one thing at a time; it never puts a card aside.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (panel) setPanel(null);
      else if (quoting) leaveQuote();
      else if (beside) shut();
      else if (note) setNote(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const onStage = quotingJob
    ? quotingJob
    : note?.kind === 'job'
      ? note.jobId
      : note?.kind === 'invoices'
        ? 'invoices'
        : note?.kind === 'note'
          ? note.key
          : note
            ? null
            : (top?.key ?? null);

  const panels: Record<PanelName, () => ReactElement> = {
    activity: () => (
      <ActivityPanel
        queue={queue}
        home={home}
        cards={stacks}
        notes={notes}
        settings={settings ? SETTINGS : null}
        spam={spam ? { key: SPAM, count: unchecked.length } : null}
        anyTags={!!tagged.data?.tags.length}
        open={onStage}
        now={now}
        onOpen={openRow}
      />
    ),
    team: () => <TeamPanel home={home} onHandyman={openHandyman} />,
  };

  const closed = () => go('/desk');
  /** A customer's cards or notes as one card, wherever it stands. */
  const needCard = (
    key: string,
    title: string,
    on: { aside: () => void; done: () => void; words: string },
  ) => (
    <NeedCard
      key={key}
      stack={note ? noteStack : stack}
      title={title}
      now={now}
      canManage={canManage}
      canDecide={canDecide}
      refundLimitPence={queue.data?.refundLimitPence}
      conversationOpen={!!beside}
      focus={focus}
      onConversation={() => {
        setWrite(null);
        setTalking(!beside);
      }}
      onWrite={(ask) => {
        setWrite((last) => ({ ...ask, key, n: (last?.n ?? 0) + 1 }));
        setTalking(true);
      }}
      onAside={() => {
        shut();
        on.aside();
      }}
      onDone={on.done}
      doneWords={on.words}
      onOpen={openNote}
    />
  );
  const closeNote = () => setNote(null);

  const card = quotingJob ? (
    <DeskQuoteCard
      key={quotingJob}
      jobId={quotingJob}
      focusAdd={quotingJob === started}
      narrow={narrow}
      onClose={closed}
      onDone={() => {
        setNote(null);
        go('/desk');
      }}
    />
  ) : quoting ? (
    <DeskWhoFor
      now={now}
      onPick={(jobId) => go(quotePath(jobId))}
      onStarted={(jobId) => {
        setStarted(jobId);
        go(quotePath(jobId));
      }}
      onClose={closed}
    />
  ) : note?.kind === 'note' ? (
    needCard(note.key, note.title, { aside: closeNote, done: closeNote, words: 'Back to cards' })
  ) : note?.kind === 'tags' ? (
    <section aria-label="Spam tags" className="hb-card">
      <SpamCheck tags={tagged.data?.tags ?? []} now={now} onOpen={openRow} onBack={closeNote} />
    </section>
  ) : note ? (
    <DeskCard
      target={note}
      now={now}
      canDecide={canDecide}
      focus={focus}
      onOpen={openNote}
      onClose={() => setNote(null)}
    />
  ) : top ? (
    <Pile
      at={top.at}
      count={pile.count}
      unseen={pile.unseen.length}
      onStep={pile.step}
      onNew={() => openCard(pile.unseen[0]!)}
    >
      {top.key === SETTINGS && !top.gone ? (
        <section aria-label="Needs you" tabIndex={-1} className="hb-card">
          <div className="hb-card-meta">
            <Chip kind="Decision" />
            <span className="hb-mono">Business settings</span>
            <AsideButton onClick={pile.putAside} />
          </div>
          <div className="hb-card-body">
            <SettingsToCosign />
          </div>
        </section>
      ) : top.key === SPAM && !top.gone ? (
        <section aria-label="Needs you" tabIndex={-1} className="hb-card">
          <div className="hb-card-meta">
            <Chip kind="Decision" />
            <span className="hb-mono">{plural(unchecked.length, 'sender')}</span>
            <AsideButton onClick={pile.putAside} />
          </div>
          <SpamCheck tags={tagged.data?.tags ?? []} now={now} onOpen={openRow} />
        </section>
      ) : (
        needCard(top.key, top.title, {
          aside: pile.putAside,
          done: pile.dismiss,
          words: pile.count > 1 ? 'Next card' : 'Show the morning brief',
        })
      )}
    </Pile>
  ) : cards ? (
    <Brief now={now} />
  ) : null;

  const failures = (
    <>
      {queue.isPending && <Loading label="Loading what needs you" />}
      {queue.isError && !queue.data && <Failed what="what needs you" onRetry={() => void queue.refetch()} />}
    </>
  );

  const stage = (
    <div className="hb-stage">
      {narrow && !note && !quoting && failures}
      <div className="hb-table">
        {!(narrow && beside) && card}
        {beside && (
          <ConversationSide
            of={beside}
            asked={ready ? { purpose: ready.purpose, n: ready.n } : undefined}
            onClose={shut}
          />
        )}
      </div>
      {/* The place of the box where Ben will ask the desk to act. */}
      <div className="hb-foot" aria-hidden="true" />
    </div>
  );

  const heads: Record<PanelName, [string, string]> = {
    activity: ['Activity', queue.data ? `${stacks.length} waiting on you` : ''],
    team: ['Team', home.data ? workingThisWeek(home.data) : ''],
  };

  if (pipeline)
    return (
      <div className="hs-span hb-pipeline">
        <h1 className="hs-sr">Pipeline</h1>
        <DeskPipeline home={home} now={now} onOpen={openFromPipeline} />
        {/* The place of the box where Ben will ask the desk to act. */}
        <div className="hb-foot" aria-hidden="true" />
      </div>
    );

  if (team)
    return (
      <div className="hs-span hb-team-tab">
        <h1 className="hs-sr">Team</h1>
        <DeskTeam
          partyId={team[1] ?? null}
          home={home.data}
          now={now}
          capabilities={capabilities}
          onHandyman={openHandyman}
          onList={() => go('/desk/team')}
          onJob={openFromTeam}
          onCard={(exceptionId, jobId) => openFromTeam(jobId, exceptionId)}
        />
        {/* The place of the box where Ben will ask the desk to act. */}
        <div className="hb-foot" aria-hidden="true" />
      </div>
    );

  return (
    <div className={`hs-span hb${(beside || quotingJob) && !narrow ? ' hb-folded' : ''}`}>
      <h1 className="hs-sr">Today</h1>
      {!narrow ? (
        <>
          <div className="hb-rail hb-left">{panels.team()}</div>
          {stage}
          <div className="hb-rail hb-right">{panels.activity()}</div>
        </>
      ) : panel ? (
        <div className="hb-over">
          <button type="button" className="hb-btn" onClick={() => setPanel(null)}>
            Back to cards
          </button>
          {panels[panel]()}
        </div>
      ) : (
        <>
          <div className="hb-heads">
            {(Object.keys(heads) as PanelName[]).map((name) => (
              <button key={name} type="button" onClick={() => setPanel(name)}>
                <span className="hb-label">{heads[name][0]}</span>
                <span className="hb-mono">{heads[name][1]}</span>
              </button>
            ))}
          </div>
          {stage}
        </>
      )}
    </div>
  );
}
