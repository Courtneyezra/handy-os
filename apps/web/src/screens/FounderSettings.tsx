/**
 * The founder's settings: each of them as the business runs on it today, grouped, with where
 * its value comes from, who signs a change, and its last change. Tapping a setting shows its parts.
 * A setting built to be changed is changed here through a preview of what the change would do; one
 * that needs a co-sign waits for Ben's or a second signer's, and shows here while it waits.
 */
import {
  isFounderSettingEditId,
  type FounderSettingSource,
  type FounderSettingView,
} from '@handy-os/contracts';
import { Button, Chip, KeyValue } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { FounderAccounts } from './FounderAccounts';
import { FounderSettingEditor } from './FounderSettingEditor';
import { SettingProposalCard } from './SettingProposal';

const SOURCE: Record<FounderSettingSource, { label: string; tone: 'a' | 'g' | 's' }> = {
  set: { label: 'Set by you', tone: 'g' },
  default: { label: 'Default', tone: 's' },
  // Not amber: nothing here waits on a person.
  code: { label: 'Fixed for now', tone: 's' },
};

const SIGNER: Record<FounderSettingView['signer'], string> = {
  founder: 'You decide',
  ben: 'Ben co-signs',
  second_signer: 'A second signer co-signs',
};

function SettingRow({
  setting,
  open,
  onToggle,
}: {
  setting: FounderSettingView;
  open: boolean;
  onToggle: () => void;
}) {
  const source = SOURCE[setting.source];
  const details = `setting-${setting.id}`;
  const [editing, setEditing] = useState(false);
  const editable = setting.edit !== null && isFounderSettingEditId(setting.id);
  return (
    <li>
      <div className="fp-setting-head">
        <div>
          <b>{setting.label}</b>
          <p className="hs-tiny hs-mut">{setting.summary}</p>
        </div>
        <div className="fp-setting-state">
          {setting.pending ? <Chip tone="a">Waiting for a co-sign</Chip> : null}
          <Chip tone={source.tone}>{source.label}</Chip>
        </div>
        <div className="fp-show">
          <Button
            variant="ghost"
            size="sm"
            block={false}
            aria-expanded={open}
            aria-controls={details}
            onClick={onToggle}
          >
            {open ? `Hide ${setting.label.toLowerCase()}` : `Show ${setting.label.toLowerCase()}`}
          </Button>
        </div>
      </div>
      {open ? (
        <div id={details} className="fp-open">
          {setting.facts.length ? (
            <KeyValue rows={setting.facts.map((fact) => [fact.label, fact.value])} />
          ) : null}
          <p className="hs-tiny hs-mut">
            {SIGNER[setting.signer]}.{' '}
            {setting.lastChange
              ? `Last changed ${dayTimeLabel(setting.lastChange.at)} by ${setting.lastChange.by}; ${setting.lastChange.versions} in its history.`
              : setting.source === 'code'
                ? 'Becomes a setting you can change in a later release.'
                : 'Never changed.'}
          </p>
          {setting.id === 'autonomy' && (
            <Link href="/desk/ladder">Open autonomy and catalogue quote policy</Link>
          )}
          {setting.pending ? <SettingProposalCard proposal={setting.pending} /> : null}
          {editable && isFounderSettingEditId(setting.id) ? (
            editing ? (
              <FounderSettingEditor
                id={setting.id}
                label={setting.label}
                edit={setting.edit}
                signer={setting.signer}
                onDone={() => setEditing(false)}
              />
            ) : (
              <div>
                <Button variant="slate" size="sm" block={false} onClick={() => setEditing(true)}>
                  Change {setting.label.toLowerCase()}
                </Button>
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function FounderSettings() {
  const view = useRoute('founderSettings');
  const [open, setOpen] = useState<string | null>(null);

  if (view.isPending) return <Loading label="Loading the settings" />;
  if (view.isError) return <Failed what="the settings" onRetry={() => void view.refetch()} />;

  return (
    <div className="fp-page">
      <div className="fp-head">
        <PageTitle
          title="Settings"
          about="What the business runs on today. A change shows what it would do before it goes live."
        />
      </div>
      <p>
        <Link href="/founder/staff">Staff and roles</Link>
      </p>
      {view.data.groups.map((group) => (
        <section key={group.id} aria-label={group.title} className="fp-group">
          <h2>{group.title}</h2>
          <ul className="fp-rows">
            {group.settings.map((setting) => (
              <SettingRow
                key={setting.id}
                setting={setting}
                open={open === setting.id}
                onToggle={() => setOpen((current) => (current === setting.id ? null : setting.id))}
              />
            ))}
          </ul>
        </section>
      ))}
      <FounderAccounts />
    </div>
  );
}
