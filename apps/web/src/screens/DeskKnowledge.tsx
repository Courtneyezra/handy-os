/**
 * The knowledge base (rulings 11, 168, 182, 267): the business's answers about itself, which the
 * agents say to customers in the words approved here. A new entry or new words for an approved one
 * wait as a draft, and the agents keep the approved words until the draft is approved; a seeded draft
 * needs its facts checked first. Who signs is the topic's: any admin an ordinary topic, Ben a reserved
 * one. The API refuses whatever this page offers wrongly; the page only hides what nobody may press.
 */
import {
  KB_TOKENS,
  KB_TOPICS,
  KB_TOPIC_TABLE,
  kbApproveCapability,
  type Capability,
  type KbTopic,
  type KnowledgeEntryView,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';

const FILTERS = ['all', 'fact_check', 'draft', 'approved', 'retired'] as const;
type Filter = (typeof FILTERS)[number];

const FILTER_WORDS: Record<Filter, string> = {
  all: 'All',
  fact_check: 'Needs fact check',
  draft: 'Waiting for approval',
  approved: 'Approved',
  retired: 'Retired',
};

const REFUSAL_WORDS: Record<string, string> = {
  not_signer: 'Only Ben signs an entry on this topic.',
  needs_fact_check: 'Check its facts first, then approve it.',
  stale_draft: 'The draft changed since you opened it: read it again before approving.',
  no_draft: 'There is no draft waiting.',
  key_taken: 'An entry with that id already exists.',
  topic_fixed: 'The topic cannot change once the entry has been approved.',
  already_retired: 'It is already retired.',
  unknown_token: 'One of the {names} is not a setting the page knows: use one listed under the box.',
  forbidden: 'You cannot do that here.',
};

const changes = ['deskKnowledge'] as const;

const shows = (filter: Filter, entry: KnowledgeEntryView): boolean =>
  filter === 'all' ||
  (filter === 'fact_check' && entry.factCheck === 'needed') ||
  (filter === 'draft' && entry.draft !== null && entry.status !== 'retired') ||
  entry.status === filter;

const matches = (search: string, entry: KnowledgeEntryView): boolean => {
  const words = search.trim().toLowerCase();
  if (!words) return true;
  return [
    entry.key,
    entry.question,
    entry.approved?.words,
    entry.draft?.words,
    KB_TOPIC_TABLE[entry.topic].label,
  ]
    .filter(Boolean)
    .some((text) => text!.toLowerCase().includes(words));
};

function TopicSelect({ value, onChange }: { value: KbTopic; onChange: (topic: KbTopic) => void }) {
  return (
    <label className="hs-stack">
      Topic
      <select
        className="hs-field"
        value={value}
        onChange={(event) => onChange(event.target.value as KbTopic)}
      >
        {KB_TOPICS.map((topic) => (
          <option key={topic} value={topic}>
            {KB_TOPIC_TABLE[topic].label}
            {KB_TOPIC_TABLE[topic].signs === 'ben' ? ' (Ben signs)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

function NewEntry() {
  const create = usePost('deskKnowledgeCreate', {}, changes);
  const [topic, setTopic] = useState<KbTopic>('other');
  const [question, setQuestion] = useState('');
  const [words, setWords] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  return (
    <form
      className="hs-card hs-stack"
      aria-label="New entry"
      onSubmit={(event) => {
        event.preventDefault();
        setRefused(null);
        create.mutate(
          { topic, question, words },
          {
            onSuccess: () => {
              setQuestion('');
              setWords('');
            },
            onError: (error) => setRefused(refusalOf(error) ?? 'failed'),
          },
        );
      }}
    >
      <TopicSelect value={topic} onChange={setTopic} />
      <label className="hs-stack">
        The customer’s question
        <input
          className="hs-field"
          value={question}
          maxLength={160}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </label>
      <label className="hs-stack">
        Our answer, as the customer will read it
        <textarea
          className="hs-field"
          rows={3}
          value={words}
          maxLength={600}
          onChange={(e) => setWords(e.target.value)}
        />
      </label>
      <Muted>
        Name a setting instead of typing its value, so the answer follows it:{' '}
        {Object.keys(KB_TOKENS)
          .map((token) => `{${token}}`)
          .join(', ')}
        .
      </Muted>
      <Button variant="dark" type="submit" disabled={create.isPending || !question.trim() || !words.trim()}>
        Add as a draft
      </Button>
      {refused ? <p role="alert">{REFUSAL_WORDS[refused] ?? 'That did not go through.'}</p> : null}
    </form>
  );
}

function EntryCard({
  entry,
  capabilities,
}: {
  entry: KnowledgeEntryView;
  capabilities: readonly Capability[];
}) {
  const params = { entryId: entry.id };
  const approve = usePost('deskKnowledgeApprove', params, changes);
  const edit = usePost('deskKnowledgeEdit', params, changes);
  const checked = usePost('deskKnowledgeFactCheck', params, changes);
  const retire = usePost('deskKnowledgeRetire', params, changes);
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState(entry.question);
  const [words, setWords] = useState(entry.draft?.words ?? entry.approved?.words ?? '');
  const [refused, setRefused] = useState<string | null>(null);
  const canEdit = capabilities.includes('knowledge.edit');
  const canSign = capabilities.includes(kbApproveCapability(entry.topic, entry.key));
  const busy = approve.isPending || edit.isPending || checked.isPending || retire.isPending;
  const onError = (error: Error) => setRefused(refusalOf(error) ?? 'failed');
  return (
    <li className="hs-card hs-stack" aria-label={entry.question}>
      <p>
        <strong>{entry.question}</strong>{' '}
        <Chip tone={entry.status === 'approved' ? 'g' : entry.status === 'retired' ? 'd' : 'a'}>
          {entry.status === 'approved' ? 'Approved' : entry.status === 'retired' ? 'Retired' : 'Draft'}
        </Chip>{' '}
        {entry.factCheck === 'needed' ? <Chip tone="r">Needs fact check</Chip> : null}
      </p>
      <Muted>
        {KB_TOPIC_TABLE[entry.topic].label} ·{' '}
        {entry.signs === 'founder'
          ? 'Founder signs'
          : entry.signs === 'ben'
            ? 'Ben signs'
            : 'any admin signs'}{' '}
        · cited as {entry.key}
      </Muted>
      {entry.approved ? (
        <div className="hs-stack">
          <Muted>
            What the agents say (version {entry.approved.version}, approved by {entry.approved.approvedBy})
          </Muted>
          <p>{entry.approved.question}</p>
          <p>{entry.approved.words}</p>
        </div>
      ) : null}
      {entry.draft ? (
        <div className="hs-stack">
          <Muted>Draft waiting, never said until approved (version {entry.draft.version})</Muted>
          <p>{entry.draft.question}</p>
          <p>{entry.draft.words}</p>
        </div>
      ) : null}
      {Object.entries(entry.tokens).map(([token, value]) => (
        <Muted key={token}>
          {`{${token}}`}{' '}
          {value === null
            ? 'has no value yet, so the agents do not say this entry'
            : `is filled in now as “${value}”`}
        </Muted>
      ))}
      {entry.factCheckNote ? <Muted>To check: {entry.factCheckNote}</Muted> : null}
      <Muted>Source: {entry.source}</Muted>
      {editing ? (
        <form
          className="hs-stack"
          aria-label={`Edit ${entry.question}`}
          onSubmit={(event) => {
            event.preventDefault();
            setRefused(null);
            edit.mutate({ question, words }, { onSuccess: () => setEditing(false), onError });
          }}
        >
          <label className="hs-stack">
            The customer’s question
            <input
              className="hs-field"
              value={question}
              maxLength={160}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </label>
          <label className="hs-stack">
            Our answer
            <textarea
              className="hs-field"
              rows={3}
              value={words}
              maxLength={600}
              onChange={(e) => setWords(e.target.value)}
            />
          </label>
          <div className="hs-row">
            <Button
              size="sm"
              block={false}
              type="submit"
              disabled={busy || !question.trim() || !words.trim()}
            >
              Save as draft
            </Button>
            <Button size="sm" variant="ghost" block={false} type="button" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="hs-row">
          {entry.factCheck === 'needed' && canEdit ? (
            <Button size="sm" block={false} disabled={busy} onClick={() => checked.mutate({}, { onError })}>
              Facts checked
            </Button>
          ) : null}
          {entry.draft && canSign ? (
            <Button
              size="sm"
              block={false}
              disabled={busy || entry.factCheck === 'needed'}
              onClick={() =>
                approve.mutate(
                  {
                    versionId: entry.draft!.versionId,
                    question: entry.draft!.question,
                    words: entry.draft!.words,
                  },
                  { onError },
                )
              }
            >
              Approve
            </Button>
          ) : null}
          {canEdit ? (
            <Button
              size="sm"
              variant="ghost"
              block={false}
              disabled={busy}
              onClick={() => {
                setQuestion(entry.draft?.question ?? entry.approved?.question ?? entry.question);
                setWords(entry.draft?.words ?? entry.approved?.words ?? '');
                setEditing(true);
              }}
            >
              Edit
            </Button>
          ) : null}
          {canEdit && entry.status !== 'retired' ? (
            <Button
              size="sm"
              variant="ghost"
              block={false}
              disabled={busy}
              onClick={() => retire.mutate({}, { onError })}
            >
              Retire
            </Button>
          ) : null}
        </div>
      )}
      {entry.history.length > 1 ? (
        <details>
          <summary className="hs-tiny">Earlier versions</summary>
          <ul className="hs-stack">
            {entry.history
              .filter((v) => v.status === 'superseded')
              .map((v) => (
                <li key={v.versionId} className="hs-tiny hs-mut">
                  Version {v.version}, approved by {v.approvedBy}: {v.question} {v.words}
                </li>
              ))}
          </ul>
        </details>
      ) : null}
      {refused ? (
        <p role="alert">
          {refused === 'not_signer' && entry.signs === 'founder'
            ? 'Only the founder signs this entry.'
            : (REFUSAL_WORDS[refused] ?? 'That did not go through.')}
        </p>
      ) : null}
    </li>
  );
}

/** The drafts waiting for a signature this person may give. A retired entry's draft waits for nobody. */
export const draftsToSign = (
  entries: readonly KnowledgeEntryView[],
  capabilities: readonly Capability[],
): KnowledgeEntryView[] =>
  entries.filter(
    (entry) =>
      entry.draft !== null &&
      entry.status !== 'retired' &&
      capabilities.includes(kbApproveCapability(entry.topic, entry.key)),
  );

/** The card shows this many drafts; the rest are in the knowledge base. */
const DRAFTS_SHOWN = 5;

/** The Knowledge base card, on the pile while a draft waits for his signature. */
export function KnowledgeToSign({
  drafts,
  capabilities,
}: {
  drafts: readonly KnowledgeEntryView[];
  capabilities: readonly Capability[];
}) {
  const more = drafts.length - DRAFTS_SHOWN;
  return (
    <section aria-label="Knowledge base drafts to sign" className="hs-stack">
      <h2>Knowledge base drafts to sign</h2>
      <p className="hb-row-about">The agents say only approved words; a draft is never said.</p>
      <ul className="hs-stack">
        {drafts.slice(0, DRAFTS_SHOWN).map((entry) => (
          <EntryCard key={entry.id} entry={entry} capabilities={capabilities} />
        ))}
      </ul>
      <Link href="/desk/knowledge" className="dk-link">
        {more > 0 ? `${more} more in the knowledge base` : 'Open the knowledge base'}
      </Link>
    </section>
  );
}

export function DeskKnowledge() {
  const knowledge = useRoute('deskKnowledge');
  const me = useRoute('me');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const capabilities = me.data?.capabilities ?? [];
  if (knowledge.isPending) return <Loading label="Loading the knowledge base" />;
  if (knowledge.isError) return <Failed what="the knowledge base" onRetry={() => void knowledge.refetch()} />;
  const shown = knowledge.data.entries.filter((e) => shows(filter, e) && matches(search, e));
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        level={2}
        title="Knowledge base"
        about="What we tell customers about the business. The agents say only approved words; a draft is never said."
      />
      <div className="hs-stack">
        <label className="hs-stack">
          Search
          <input
            className="hs-field"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="hs-row" role="group" aria-label="Show">
          {FILTERS.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={filter === value ? 'dark' : 'ghost'}
              block={false}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {FILTER_WORDS[value]}
            </Button>
          ))}
        </div>
      </div>
      <Section title="Entries" count={shown.length}>
        {shown.length ? (
          <ul className="hs-stack">
            {shown.map((entry) => (
              <EntryCard key={entry.id} entry={entry} capabilities={capabilities} />
            ))}
          </ul>
        ) : (
          <Empty title="Nothing here" />
        )}
      </Section>
      {capabilities.includes('knowledge.edit') ? (
        <Section title="Add an entry">
          <NewEntry />
        </Section>
      ) : null}
    </div>
  );
}
