/**
 * Ben's one screen (ruling 290), in four views: the cards, the pipeline of every live job
 * (`DeskPipeline`), the team (`DeskTeam`) and the landlords (`DeskLandlords`). A job pressed on the
 * pipeline or in the team opens its card among the cards. Which view, and what is open on it, is the
 * address (`deskPlace`), so an old page's address lands where its work now is.
 *
 * In the cards view, a pile of cards in the middle, one at a time; the team to the left; to the right
 * Activity: what waits on him, what moves without him, the notes that need nothing from him, the
 * email log and what happened lately, under tabs he can sort (HAO-269). One customer's cards fold
 * into one stack, whatever jobs and conversations they are about (the founder's instruction of
 * 23 Nov 2026). The pile also holds a card each for the settings he co-signs, the payments not yet
 * finished and the knowledge base drafts he may sign, while there are any. With no card up, the
 * stage holds the morning brief. Settings, the payments, a mail and a card in full open on the
 * stage as a sheet with Close. Narrower than 900px it is one column at a time (ruling 98).
 *
 * It reads the desk's own routes and decides nothing itself: every button is an action the API
 * already offers, through the card or the form that carries it.
 *
 * The layout is adapted from Infinitary (src/renderer/src/features/shell and features/stage).
 * Copyright (c) 2026 Infinitary Labs, Inc. MIT License: apps/web/public/third-party-notices.txt.
 */
import { routeOpenTo, type PipelineCard } from '@handy-os/contracts';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { deskPlace, teamPath, type DeskPlace } from '../lib/deskPlace';
import { quoteAt, quotePath } from '../lib/deskQuote';
import { plural } from '../lib/format';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Empty, Failed, Loading } from '../ui/states';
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
import { EmailRows, OpenedEmail } from './DeskEmail';
import { DeskException } from './DeskException';
import { SettingsToCosign } from './DeskExceptions';
import type { Opens } from './activityRows';
import { draftsToSign, KnowledgeToSign } from './DeskKnowledge';
import { DeskLandlords } from './DeskLandlords';
import { DeskPayouts, PaymentsDue, paymentsDue } from './DeskPayouts';
import { DeskPipeline } from './DeskPipeline';
import { DeskQuoteCard } from './DeskQuoteCard';
import { ActivityPanel, TeamPanel, workingThisWeek } from './DeskRails';
import { DeskSettings } from './DeskSettings';
import { DeskSheet } from './DeskSheet';
import { SpamCheck } from './SpamCheck';
import { arrivalsOf, pileAndNotes, stackTitle } from './deskStacks';
import { Brief, Pile } from './DeskStage';
import { DeskTeam } from './DeskTeam';
import { DeskVisitPay } from './DeskVisitPay';
import { DeskWhoFor } from './DeskWhoFor';
import { useDeskPile, type PileCard } from './useDeskPile';

export { stacksOf } from './deskStacks';

/** No customer's key can be one of these: theirs are ids, or start with what they name. */
const SETTINGS = 'settings';
const SPAM = 'spam_check';
const PAYMENTS = 'payments';
const KNOWLEDGE = 'knowledge';

const CARDS: DeskPlace = { view: 'cards' };

/** A read the pile waits for: one this person may not ask is not waited for. */
const settled = (open: boolean, read: { isPending: boolean }) => !open || !read.isPending;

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
  const may = {
    payments: routeOpenTo('deskPayouts', capabilities),
    knowledge: routeOpenTo('deskKnowledge', capabilities),
    email: routeOpenTo('deskEmail', capabilities),
  };
  const payouts = useRoute('deskPayouts', {}, { enabled: may.payments, refetchInterval: LIVE_REFRESH_MS });
  const knowledge = useRoute('deskKnowledge', undefined, {
    enabled: may.knowledge,
    refetchInterval: LIVE_REFRESH_MS,
  });
  const emails = useRoute('deskEmail', undefined, { enabled: may.email, refetchInterval: LIVE_REFRESH_MS });

  const narrow = useMediaQuery(NARROW);
  const [location, go] = useLocation();
  const place = deskPlace(location) ?? CARDS;
  const sheet = place.view === 'cards' ? place.sheet : undefined;
  // The quote card is held in the address, so the top bar, a job's card and the pipeline all open it.
  const quoting = routeOpenTo('deskManualQuote', capabilities) ? quoteAt(location) : null;
  const quotingJob = quoting && quoting !== 'who' ? quoting.jobId : null;
  // The job Ben has just started from New quote, whose card opens ready for its first line.
  const [started, setStarted] = useState<string | null>(null);
  /** Back to the cards from whatever the address holds over them. */
  const leave = () => {
    if (location !== '/desk') go('/desk');
  };
  // What he opened over the pile: a card of its own, or every spam tag.
  const [note, setNote] = useState<DeskCardTarget | Extract<Opens, { kind: 'tags' }> | null>(null);
  const [mail, setMail] = useState<string | null>(null);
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
  const due = payouts.data ? paymentsDue(payouts.data) : 0;
  const payments: PileCard | null =
    payouts.data && due > 0
      ? {
          key: PAYMENTS,
          arrivals: Object.fromEntries(
            [
              ...payouts.data.jobs.map((job) => job.jobId),
              ...payouts.data.visits.map((visit) => visit.visitId),
            ].map((id) => [id, 0]),
          ),
          title: 'Payments due',
        }
      : null;
  const drafts = knowledge.data ? draftsToSign(knowledge.data.entries, capabilities) : [];
  const toSign: PileCard | null = drafts.length
    ? {
        key: KNOWLEDGE,
        // A draft rewritten since he put the card aside is a new one to read.
        arrivals: Object.fromEntries(drafts.map((entry) => [`${entry.id}:${entry.draft?.versionId}`, 0])),
        title: 'Knowledge base drafts to sign',
      }
    : null;
  const standing = [
    ...(payments ? [{ key: PAYMENTS, title: payments.title, about: `${due} not finished` }] : []),
    ...(toSign
      ? [{ key: KNOWLEDGE, title: 'Knowledge base', about: `${plural(drafts.length, 'draft')} to sign` }]
      : []),
  ];
  // Every read settles before the pile is first laid, so none of these arrives as a new card.
  const cards: PileCard[] | undefined =
    queue.data &&
    !proposals.isPending &&
    !tagged.isPending &&
    settled(may.payments, payouts) &&
    settled(may.knowledge, knowledge)
      ? [
          ...(settings ? [settings] : []),
          ...(spam ? [spam] : []),
          ...stacks.map((stack) => ({
            key: stack.key,
            arrivals: arrivalsOf(stack.items),
            title: stackTitle(stack.items),
          })),
          // A customer's card leads: the payments and the drafts wait their turn behind them.
          ...[payments, toSign].filter((card) => card !== null),
        ]
      : undefined;
  const showing = place.view === 'cards' && !quoting && !sheet && !mail && !note && !(narrow && panel);
  const pile = useDeskPile(cards, showing);
  const top = pile.current;
  const stack = stacks.find((one) => one.key === top?.key);
  // A note he opened keeps its place when something to decide arrives for the same customer.
  const noteStack =
    note?.kind === 'note' ? [...stacks, ...notes].find((one) => one.key === note.key) : undefined;
  const over = !!quoting || !!sheet || !!mail;
  const talk = over
    ? null
    : note
      ? conversationOf(noteStack)
      : top && !top.gone
        ? conversationOf(stack)
        : null;
  const shown = note ? (note.kind === 'note' ? note.key : undefined) : top?.key;
  const ready = write && write.key === shown ? write : null;
  const beside = talking && !over ? (ready ?? talk) : null;
  const shut = () => {
    setTalking(false);
    setWrite(null);
  };
  useEffect(() => {
    const at = deskPlace(location);
    if (quoteAt(location) || (at?.view === 'cards' && at.sheet)) setPanel(null);
  }, [location]);

  // An address that names an Activity tab opens Activity on a phone, once: he may then go back.
  const askedTab = place.view === 'cards' ? place.activity : undefined;
  const [answeredTab, setAnsweredTab] = useState<string | undefined>(undefined);
  if (askedTab !== answeredTab) {
    setAnsweredTab(askedTab);
    if (askedTab && narrow) setPanel('activity');
  }

  // The receipts' old address brings the first card that holds one to the front, once.
  const receipts = place.view === 'cards' && !!place.receipts;
  const receiptKey = receipts
    ? stacks.find((one) => one.items.some((item) => item.kind === 'receipt_to_check'))?.key
    : undefined;
  const receiptsShown = useRef(false);
  const { show } = pile;
  useEffect(() => {
    if (!receipts) receiptsShown.current = false;
    else if (receiptKey && !receiptsShown.current) {
      receiptsShown.current = true;
      show(receiptKey);
    }
  }, [receipts, receiptKey, show]);

  const asked = () => {
    focusRef.current = true;
    setFocusToken((token) => token + 1);
    setPanel(null);
  };
  const openNote = (target: NonNullable<typeof note>) => {
    if (target.kind === 'email') return openMail(target.emailId);
    asked();
    leave();
    setMail(null);
    setNote(target);
  };
  const openCard = (key: string) => {
    asked();
    leave();
    setMail(null);
    setNote(null);
    if (key !== top?.key) shut();
    pile.show(key);
  };
  const openMail = (emailId: string) => {
    asked();
    leave();
    shut();
    setMail(emailId);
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
  };
  const openFromTeam = (jobId: string, exceptionId?: string) => {
    const asking = stacks.find((one) => one.items.some((item) => item.id === exceptionId));
    if (asking) openCard(asking.key);
    else openNote({ kind: 'job', jobId });
  };
  const openHandyman = (partyId: string) => {
    setPanel(null);
    go(teamPath(partyId));
  };

  useEffect(() => {
    // Escape shuts what lies over the card, one thing at a time; it never puts a card aside.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (panel) setPanel(null);
      else if (quoting || sheet) leave();
      else if (mail) setMail(null);
      else if (beside) shut();
      else if (note) setNote(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const onStage = quotingJob
    ? quotingJob
    : sheet
      ? sheet.kind === 'job'
        ? sheet.jobId
        : sheet.kind === 'payments'
          ? PAYMENTS
          : null
      : mail
        ? null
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
        standing={standing}
        open={onStage}
        now={now}
        onOpen={openRow}
        email={
          may.email
            ? {
                unread: emails.data?.unread,
                rows: <EmailRows list={emails} open={mail} now={now} onOpen={openMail} />,
              }
            : undefined
        }
        asked={askedTab}
      />
    ),
    team: () => <TeamPanel home={home} onHandyman={openHandyman} />,
  };

  /** A page this person may not open says so in the sheet's place. */
  const sheetOf = (
    label: string,
    open: boolean,
    body: () => ReactNode,
    { wide = false, closeWords }: { wide?: boolean; closeWords?: string } = {},
  ) => (
    <DeskSheet
      label={label}
      onClose={leave}
      closeWords={closeWords}
      className={wide ? 'hb-sheet-wide' : undefined}
    >
      {open ? body() : <Empty title="This isn't open to you" />}
    </DeskSheet>
  );
  /** One of the pile's own cards: what waits on him that is no customer's. */
  const standingCard = (label: string, body: ReactNode) => (
    <section aria-label="Needs you" tabIndex={-1} className="hb-card">
      <div className="hb-card-meta">
        <Chip kind="Decision" />
        <span className="hb-mono">{label}</span>
        <AsideButton onClick={pile.putAside} />
      </div>
      <div className="hb-card-body">{body}</div>
    </section>
  );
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
  const atHome = sheet?.kind === 'home' || note?.kind === 'home';

  const card = quotingJob ? (
    <DeskQuoteCard
      key={quotingJob}
      jobId={quotingJob}
      focusAdd={quotingJob === started}
      narrow={narrow}
      onClose={leave}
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
      onClose={leave}
    />
  ) : sheet?.kind === 'brief' ? (
    <div className="hb-brief-at">
      <Brief now={now} />
      {pile.count > 0 && (
        <button type="button" className="hb-btn" onClick={leave}>
          {`Back to cards (${pile.count})`}
        </button>
      )}
    </div>
  ) : sheet?.kind === 'item' ? (
    // On a card Close means closing what it asks, so leaving the card is named for where it goes.
    sheetOf(
      'Card',
      routeOpenTo('deskExceptions', capabilities),
      () => <DeskException exceptionId={sheet.exceptionId} />,
      { closeWords: 'Back to cards' },
    )
  ) : sheet?.kind === 'job' ? (
    <DeskCard
      key={sheet.jobId}
      target={{ kind: 'job', jobId: sheet.jobId }}
      now={now}
      canDecide={canDecide}
      focus={focus}
      onOpen={openNote}
      onClose={leave}
    />
  ) : sheet?.kind === 'home' ? (
    <DeskCard
      key={sheet.propertyId}
      target={{ kind: 'home', propertyId: sheet.propertyId }}
      now={now}
      canDecide={canDecide}
      focus={focus}
      onOpen={openNote}
      onClose={leave}
    />
  ) : sheet?.kind === 'payments' ? (
    sheetOf('Payments', may.payments, () => <DeskPayouts />, { wide: true })
  ) : sheet?.kind === 'visit' ? (
    sheetOf('Home visit payment', routeOpenTo('deskVisitMoney', capabilities), () => (
      <DeskVisitPay visitId={sheet.visitId} />
    ))
  ) : sheet?.kind === 'settings' ? (
    <DeskSettings page={sheet.page} capabilities={capabilities} narrow={narrow} onClose={leave} />
  ) : mail ? (
    <DeskSheet key={mail} label="Email" onClose={() => setMail(null)}>
      <OpenedEmail emailId={mail} />
    </DeskSheet>
  ) : note?.kind === 'note' ? (
    needCard(note.key, note.title, { aside: closeNote, done: closeNote, words: 'Back to cards' })
  ) : note?.kind === 'tags' ? (
    <section aria-label="Spam tags" className="hb-card">
      <SpamCheck tags={tagged.data?.tags ?? []} now={now} onOpen={openRow} onBack={closeNote} />
    </section>
  ) : note && note.kind !== 'email' ? (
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
        standingCard('Business settings', <SettingsToCosign />)
      ) : top.key === SPAM && !top.gone ? (
        <section aria-label="Needs you" tabIndex={-1} className="hb-card">
          <div className="hb-card-meta">
            <Chip kind="Decision" />
            <span className="hb-mono">{plural(unchecked.length, 'sender')}</span>
            <AsideButton onClick={pile.putAside} />
          </div>
          <SpamCheck tags={tagged.data?.tags ?? []} now={now} onOpen={openRow} />
        </section>
      ) : top.key === PAYMENTS && !top.gone && payouts.data ? (
        standingCard('Payments', <PaymentsDue view={payouts.data} />)
      ) : top.key === KNOWLEDGE && !top.gone ? (
        standingCard('Knowledge base', <KnowledgeToSign drafts={drafts} capabilities={capabilities} />)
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
      {narrow && !note && !over && failures}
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

  if (place.view === 'pipeline')
    return (
      <div className="hs-span hb-pipeline">
        <h1 className="hs-sr">Pipeline</h1>
        <DeskPipeline home={home} now={now} onOpen={openFromPipeline} />
        {/* The place of the box where Ben will ask the desk to act. */}
        <div className="hb-foot" aria-hidden="true" />
      </div>
    );

  if (place.view === 'team')
    return (
      <div className="hs-span hb-team-tab">
        <h1 className="hs-sr">Team</h1>
        <DeskTeam
          partyId={place.partyId}
          part={place.part}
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

  if (place.view === 'landlords')
    return (
      <div className="hs-span hb-team-tab">
        <h1 className="hs-sr">Landlords</h1>
        {routeOpenTo('deskLandlords', capabilities) ? (
          <DeskLandlords
            landlordId={place.landlordId}
            capabilities={capabilities}
            onList={() => go('/desk/landlords')}
          />
        ) : (
          <Empty title="This isn't open to you" />
        )}
        {/* The place of the box where Ben will ask the desk to act. */}
        <div className="hb-foot" aria-hidden="true" />
      </div>
    );

  return (
    <div className={`hs-span hb${(beside || quotingJob || atHome) && !narrow ? ' hb-folded' : ''}`}>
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
