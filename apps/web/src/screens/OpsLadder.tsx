/**
 * The autonomy ladder (PRD.md requirement 27): per action and per segment, its recorded level,
 * how often a person agreed with it, how long a review took and how often it was edited, read from
 * the decision log. The founder promotes or demotes; the API refuses a promotion the log does not
 * hold, and never moves an action that is never agentic. A regression demotes on its own.
 */
import { RULE_RUN_ACTIONS, type LadderRungView } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { SkuAutoSendPolicy } from './SkuAutoSendPolicy';

const LEVEL_WORDS: Record<LadderRungView['level'], string> = {
  auto: 'Auto recorded',
  approve: 'Approval recorded',
  never: 'Never agentic recorded',
};

const REFUSAL_WORDS: Record<string, string> = {
  never_agentic: 'This action is never agentic.',
  closed_at_approve: 'The founder approves every draft: this action stays at approval.',
  fixed_level: 'This level is fixed. Growth drafting is switched in Founder settings.',
  promotion_not_held: 'Promotion does not hold over the decision log yet.',
  already_there: 'It is already there.',
  capped_by_global: 'Capped by the business-wide level.',
  not_a_segment: 'This action is promoted one segment at a time.',
};

/** What the business-wide step down does, in Ben's words: hold for approval, then stop altogether. */
const demoteWords = (level: LadderRungView['level'], action: string) =>
  RULE_RUN_ACTIONS.includes(action)
    ? // A rule acts at approval too, so only the step to never stops it.
      level === 'auto'
      ? 'Step down (the rule still runs)'
      : 'Stop this rule'
    : level === 'auto'
      ? 'Hold every one for approval'
      : 'Stop for every segment';

const SOURCE_WORDS: Record<NonNullable<LadderRungView['levelSource']>, string> = {
  category: 'Set for this category',
  pooled: 'Pooled across categories',
  business_wide: 'Set business-wide',
  launch: 'Starting level',
};

/** The count toward promotion, said with whose cases it counts. */
const SCOPE_WORDS: Record<NonNullable<LadderRungView['toward']>['scope'], string> = {
  pooled: 'across categories',
  category: 'in this category',
  catalogue_item: 'for this catalogue item',
};

/** The count toward promotion, said with whose cases it counts. */
const towardWords = (toward: NonNullable<LadderRungView['toward']>) =>
  `${toward.reviewed} of ${toward.of} reviewed ${SCOPE_WORDS[toward.scope]} toward promotion`;

const percent = (rate: number | null) => (rate === null ? '–' : `${Math.round(rate * 100)}%`);

function RungRow({ rung, canChange }: { rung: LadderRungView; canChange: boolean }) {
  const change = usePost('opsLadderChange', {}, ['opsLadder']);
  const [refused, setRefused] = useState<string | null>(null);
  const move = (direction: 'promote' | 'demote') => {
    setRefused(null);
    change.mutate(
      { action: rung.action, segment: rung.segment, direction },
      { onError: (error) => setRefused(refusalOf(error) ?? 'failed') },
    );
  };
  const label = `${rung.action}${rung.segment ? ` in ${rung.segment}` : ''}`;
  return (
    <li className="hs-stack" aria-label={label}>
      <p>
        <strong>{rung.segmentLabel ?? rung.segment ?? 'Every segment'}</strong>{' '}
        <Chip tone={rung.level === 'auto' ? undefined : 'a'}>{LEVEL_WORDS[rung.level]}</Chip>
        {rung.level !== rung.launchLevel ? (
          <span className="hs-tiny hs-mut"> (initially {LEVEL_WORDS[rung.launchLevel]})</span>
        ) : null}
      </p>
      <Muted>
        {rung.decisions} decisions, {rung.reviewed} reviewed · agreement {percent(rung.agreementRate)} ·
        unedited {percent(rung.uneditedRate)} · edited {percent(rung.editRate)} · review time{' '}
        {rung.approvalMinutesMedian === null ? '–' : `${Math.round(rung.approvalMinutesMedian)} min`}
        {rung.highSeverityFailures ? ` · ${rung.highSeverityFailures} high severity` : ''}
      </Muted>
      {rung.levelSource || rung.toward ? (
        <Muted>
          {[rung.levelSource && SOURCE_WORDS[rung.levelSource], rung.toward && towardWords(rung.toward)]
            .filter(Boolean)
            .join(' · ')}
        </Muted>
      ) : null}
      <Muted>Promotion: {rung.promotion.reason}</Muted>
      {canChange && !rung.fixed && (rung.segment !== null || rung.canPromote || rung.canDemote) ? (
        <div className="hs-row">
          <Button
            size="sm"
            block={false}
            disabled={!rung.canPromote || change.isPending}
            onClick={() => move('promote')}
          >
            {rung.segment === null ? 'Lift for every segment' : 'Promote'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            block={false}
            disabled={!rung.canDemote || change.isPending}
            onClick={() => move('demote')}
          >
            {rung.segment === null ? demoteWords(rung.level, rung.action) : 'Demote'}
          </Button>
        </div>
      ) : null}
      {refused ? <p role="alert">{REFUSAL_WORDS[refused] ?? 'That did not go through.'}</p> : null}
    </li>
  );
}

export function OpsLadder() {
  const ladder = useRoute('opsLadder');
  const me = useRoute('me');
  const canChange = me.data?.capabilities.includes('business.manage') ?? false;
  if (ladder.isPending) return <Loading label="Loading the ladder" />;
  if (ladder.isError) return <Failed what="the ladder" onRetry={() => void ladder.refetch()} />;
  const byAction = new Map<string, LadderRungView[]>();
  for (const rung of ladder.data.rungs)
    byAction.set(rung.action, [...(byAction.get(rung.action) ?? []), rung]);
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Autonomy"
        about="Recorded levels govern the lead agent’s actions. Promotion needs 90% unedited: catalogue quote auto-send uses its configured window (50 by default); other actions use 100, per category or, for a rare action, pooled across every category. A category that has its own level keeps it, and its first rejection demotes it at once."
      />
      {canChange && ladder.data.skuAutoSend && <SkuAutoSendPolicy policy={ladder.data.skuAutoSend} />}
      {byAction.size ? (
        [...byAction].map(([action, rungs]) => (
          <Section key={action} title={action}>
            <ul className="hs-stack">
              {rungs.map((rung) => (
                <RungRow key={`${rung.action}:${rung.segment ?? '*'}`} rung={rung} canChange={canChange} />
              ))}
            </ul>
          </Section>
        ))
      ) : (
        <Empty title="No actions on the ladder yet" />
      )}
    </div>
  );
}
