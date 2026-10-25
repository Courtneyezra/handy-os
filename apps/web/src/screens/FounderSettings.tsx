/**
 * The founder's settings: each of the eighteen as the business runs on it today, grouped, with where
 * its value comes from, who signs a change, and its last change. Tapping a setting shows its parts.
 * The ones the founder decides alone and that are built as settings can be changed here, each through
 * a preview of what the change would do; the rest say how they will be changed.
 */
import {
  isFounderSettingEditId,
  type FounderSettingSource,
  type FounderSettingView,
} from '@handy-os/contracts';
import { Button, Chip, KeyValue } from '@handy-os/ui';
import { useState } from 'react';
import { useRoute } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { FounderSettingEditor } from './FounderSettingEditor';

const SOURCE: Record<FounderSettingSource, { label: string; tone: 'a' | 'g' | 's' }> = {
  set: { label: 'Set by you', tone: 'g' },
  default: { label: 'Default', tone: 's' },
  code: { label: 'Fixed for now', tone: 'a' },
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
    <li className="hs-stack">
      <div className="hs-row">
        <div className="hs-grow">
          <b>{setting.label}</b>
          <div className="hs-tiny hs-mut">{setting.summary}</div>
        </div>
        <Chip tone={source.tone}>{source.label}</Chip>
      </div>
      <div>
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
      {open ? (
        <div id={details} className="hs-stack">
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
            {!editable && setting.source !== 'code' ? ' Changed here once its co-sign is built.' : ''}
          </p>
          {editable && isFounderSettingEditId(setting.id) ? (
            editing ? (
              <FounderSettingEditor
                id={setting.id}
                label={setting.label}
                edit={setting.edit}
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
    <div className="hs-stack hs-span">
      <PageTitle title="Settings" />
      <p className="hs-mut">
        What the business runs on today. A change shows what it would do before it goes live.
      </p>
      {view.data.groups.map((group) => (
        <section key={group.id} aria-label={group.title} className="hs-card hs-stack">
          <b>{group.title}</b>
          <ul className="hs-stack">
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
    </div>
  );
}
