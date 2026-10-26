/**
 * Changing one founder setting: its fields within their guardrails, then what the change would do
 * (each part before and after, recent quotes re-priced where a price moves), and only then the
 * change itself, with a reason if the founder gives one. A change goes live only as previewed: if
 * the value or the setting moved since, the preview is asked for again.
 */
import {
  POSTCODE_DISTRICT_PATTERN,
  POSTCODE_DISTRICT_POINTS,
  type FounderSettingEdit,
  type FounderSettingEditId,
  type FounderSettingPreview,
  type FounderSettingSigner,
} from '@handy-os/contracts';
import { Button, KeyValue } from '@handy-os/ui';
import { useRef, useState, type ReactNode } from 'react';
import { ApiFailure } from '../api/client';
import { usePost } from '../api/hooks';
import { poundsLabel } from '../lib/format';

/** Pounds as typed, to pence: whole pounds or pounds and pence, nothing else. */
const toPence = (text: string): number | null => {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match?.[1]) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0);
};
const toWhole = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);
const asPounds = (pence: number) => (pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2));

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="hs-stack">
      <span className="hs-tiny">{label}</span>
      {children}
    </label>
  );
}

function Amount({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  unit: '£' | '%' | 'minutes';
}) {
  return (
    <Field label={`${label} (${unit === '£' ? 'pounds' : unit === '%' ? 'per cent' : 'minutes'})`}>
      <input
        className="hs-field"
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** The form's text for each field, and the value it makes, or null while a field is not a number. */
type Form = { fields: Record<string, string>; flags: Record<string, boolean> };

function initialForm(id: FounderSettingEditId, edit: unknown): Form {
  const fields: Record<string, string> = {};
  const flags: Record<string, boolean> = {};
  if (id === 'price_card') {
    const e = edit as FounderSettingEdit<'price_card'>;
    fields.hourly = asPounds(e.hourlyPence);
    fields.minimum = asPounds(e.minimumChargePence);
    fields.markup = String(e.materialsMarkupPercent);
    flags.emergency = e.emergency !== null;
    fields.emergencyHourly = e.emergency ? asPounds(e.emergency.hourlyPence) : '';
    fields.emergencyMinimum = e.emergency ? asPounds(e.emergency.minimumChargePence) : '';
  } else if (id === 'date_options') {
    for (const tier of (edit as FounderSettingEdit<'date_options'>).tiers) {
      fields[`${tier.tier}.discount`] = String(tier.discountPercent);
      if (tier.premium) {
        fields[`${tier.tier}.labour`] = String(tier.premium.labourPercent);
        fields[`${tier.tier}.min`] = asPounds(tier.premium.minPence);
        fields[`${tier.tier}.max`] = asPounds(tier.premium.maxPence);
      }
    }
  } else if (id === 'welcome_gift') {
    const e = edit as FounderSettingEdit<'welcome_gift'>;
    flags.enabled = e.enabled;
    fields.min = asPounds(e.minQuotePence);
    fields.minutes = String(e.maxMinutes);
  } else if (id === 'service_options') {
    for (const option of (edit as FounderSettingEdit<'service_options'>).options) {
      flags[option.option] = option.enabled;
      fields[`${option.option}.price`] = asPounds(option.fixedPence);
      fields[`${option.option}.percent`] = String(option.percent);
    }
  } else if (id === 'deposit') {
    const e = edit as FounderSettingEdit<'deposit'>;
    fields.labour = String(e.labourPercent);
    fields.payInFull = String(e.payInFullPercent);
  } else if (id === 'pay_share') {
    fields.share = String((edit as FounderSettingEdit<'pay_share'>).percent);
  } else if (id === 'service_area') {
    const chosen = (edit as FounderSettingEdit<'service_area'>).districts;
    for (const district of chosen) if (district in POSTCODE_DISTRICT_POINTS) flags[`d:${district}`] = true;
    fields.extra = chosen.filter((d) => !(d in POSTCODE_DISTRICT_POINTS)).join(', ');
  } else if (id === 'cancellation') {
    const e = edit as FounderSettingEdit<'cancellation'>;
    fields.freeHours = String(e.freeHours);
    fields.after = e.after;
    fields.kept = e.keptPence === null ? '' : asPounds(e.keptPence);
  } else if (id === 'emoji') {
    fields.style = (edit as FounderSettingEdit<'emoji'>).style;
  } else if (id === 'call_offer') {
    const e = edit as FounderSettingEdit<'call_offer'>;
    fields.policy = e.policy;
    fields.threshold = asPounds(e.thresholdPence);
  } else if (id === 'quote_call') {
    flags.enabled = (edit as FounderSettingEdit<'quote_call'>).enabled;
  } else {
    fields.limit = asPounds((edit as FounderSettingEdit<'refund_limit'>).pence);
  }
  return { fields, flags };
}

/** The value the form makes, or null while a field does not read as a number. */
function valueOf(id: FounderSettingEditId, edit: unknown, { fields, flags }: Form): unknown {
  const all = <T,>(value: T, parts: readonly (number | null)[]) =>
    parts.some((p) => p === null) ? null : value;
  if (id === 'price_card') {
    const [hourly, minimum, markup] = [
      toPence(fields.hourly!),
      toPence(fields.minimum!),
      toWhole(fields.markup!),
    ];
    const emergency = flags.emergency
      ? {
          hourlyPence: toPence(fields.emergencyHourly!),
          minimumChargePence: toPence(fields.emergencyMinimum!),
        }
      : null;
    return all(
      { hourlyPence: hourly, minimumChargePence: minimum, materialsMarkupPercent: markup, emergency },
      [hourly, minimum, markup, emergency?.hourlyPence ?? 0, emergency?.minimumChargePence ?? 0],
    );
  }
  if (id === 'date_options') {
    const tiers = (edit as FounderSettingEdit<'date_options'>).tiers.map((tier) => ({
      tier: tier.tier,
      discountPercent: toWhole(fields[`${tier.tier}.discount`]!),
      premium: tier.premium
        ? {
            labourPercent: toWhole(fields[`${tier.tier}.labour`]!),
            minPence: toPence(fields[`${tier.tier}.min`]!),
            maxPence: toPence(fields[`${tier.tier}.max`]!),
          }
        : null,
    }));
    return all(
      { tiers },
      tiers.flatMap((t) => [t.discountPercent, ...(t.premium ? Object.values(t.premium) : [])]),
    );
  }
  if (id === 'welcome_gift') {
    const [min, minutes] = [toPence(fields.min!), toWhole(fields.minutes!)];
    return all({ enabled: flags.enabled, minQuotePence: min, maxMinutes: minutes }, [min, minutes]);
  }
  if (id === 'service_options') {
    const options = (edit as FounderSettingEdit<'service_options'>).options.map((o) => ({
      option: o.option,
      enabled: flags[o.option] ?? false,
      fixedPence: toPence(fields[`${o.option}.price`]!),
      percent: toWhole(fields[`${o.option}.percent`]!),
    }));
    return all(
      { options },
      options.flatMap((o) => [o.fixedPence, o.percent]),
    );
  }
  if (id === 'deposit') {
    const [labour, payInFull] = [toWhole(fields.labour!), toWhole(fields.payInFull!)];
    return all({ labourPercent: labour, payInFullPercent: payInFull }, [labour, payInFull]);
  }
  if (id === 'pay_share') {
    const share = toWhole(fields.share!);
    return all({ percent: share }, [share]);
  }
  if (id === 'service_area') {
    const typed = fields
      .extra!.split(/[\s,]+/)
      .map((d) => d.trim().toUpperCase())
      .filter(Boolean);
    if (typed.some((d) => !POSTCODE_DISTRICT_PATTERN.test(d))) return null;
    const picked = Object.keys(flags)
      .filter((k) => k.startsWith('d:') && k.slice(2) in POSTCODE_DISTRICT_POINTS && flags[k])
      .map((k) => k.slice(2));
    const districts = [...new Set([...picked, ...typed])].sort();
    return districts.length ? { districts } : null;
  }
  if (id === 'cancellation') {
    const hours = toWhole(fields.freeHours!);
    const after = fields.after as FounderSettingEdit<'cancellation'>['after'];
    const kept = after === 'keep_part' ? toPence(fields.kept!) : null;
    return all({ freeHours: hours, after, keptPence: kept }, [hours, after === 'keep_part' ? kept : 0]);
  }
  if (id === 'emoji') return { style: fields.style };
  if (id === 'call_offer') {
    const threshold = toPence(fields.threshold!);
    return all({ policy: fields.policy, thresholdPence: threshold }, [threshold]);
  }
  if (id === 'quote_call') return { enabled: flags.enabled ?? false };
  const limit = toPence(fields.limit!);
  return all({ pence: limit }, [limit]);
}

/** The districts to pick from, as dots placed by their approximate middles: a map, not a list. */
function AreaMap({
  chosen,
  toggle,
}: {
  chosen: (district: string) => boolean;
  toggle: (district: string) => void;
}) {
  const points = Object.entries(POSTCODE_DISTRICT_POINTS);
  const lats = points.map(([, p]) => p.latitude);
  const lons = points.map(([, p]) => p.longitude);
  const [minLat, maxLat, minLon, maxLon] = [
    Math.min(...lats),
    Math.max(...lats),
    Math.min(...lons),
    Math.max(...lons),
  ];
  const x = (lon: number) => 20 + ((lon - minLon) / (maxLon - minLon)) * 360;
  const y = (lat: number) => 20 + ((maxLat - lat) / (maxLat - minLat)) * 200;
  return (
    <svg
      viewBox="0 0 400 240"
      role="group"
      aria-label="Postcode districts on the map"
      style={{ width: '100%', maxWidth: 520 }}
    >
      {points.map(([district, p]) => {
        const on = chosen(district);
        return (
          <g
            key={district}
            role="checkbox"
            aria-checked={on}
            aria-label={district}
            tabIndex={0}
            style={{ cursor: 'pointer' }}
            onClick={() => toggle(district)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                toggle(district);
              }
            }}
          >
            <circle
              cx={x(p.longitude)}
              cy={y(p.latitude)}
              r={13}
              fill={on ? 'var(--amber-500, #f59e0b)' : 'var(--slate-100, #f1f5f9)'}
              stroke="var(--slate-500, #64748b)"
            />
            <text x={x(p.longitude)} y={y(p.latitude) + 3} fontSize={8} textAnchor="middle">
              {district}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const words = (name: string) => name.replaceAll('_', ' ');

function Fields({
  id,
  edit,
  form,
  set,
}: {
  id: FounderSettingEditId;
  edit: unknown;
  form: Form;
  set: (change: (form: Form) => Form) => void;
}) {
  const field = (name: string) => (text: string) =>
    set((f) => ({ ...f, fields: { ...f.fields, [name]: text } }));
  const flag = (name: string, label: string) => (
    <label className="hs-row">
      <input
        type="checkbox"
        checked={form.flags[name] ?? false}
        onChange={(e) => set((f) => ({ ...f, flags: { ...f.flags, [name]: e.target.checked } }))}
      />
      {label}
    </label>
  );
  if (id === 'price_card')
    return (
      <>
        <Amount label="Hourly rate" unit="£" value={form.fields.hourly!} onChange={field('hourly')} />
        <Amount label="Minimum charge" unit="£" value={form.fields.minimum!} onChange={field('minimum')} />
        <Amount label="Materials markup" unit="%" value={form.fields.markup!} onChange={field('markup')} />
        {flag('emergency', 'Set an emergency rate')}
        {form.flags.emergency ? (
          <>
            <Amount
              label="Emergency hourly rate"
              unit="£"
              value={form.fields.emergencyHourly!}
              onChange={field('emergencyHourly')}
            />
            <Amount
              label="Emergency minimum"
              unit="£"
              value={form.fields.emergencyMinimum!}
              onChange={field('emergencyMinimum')}
            />
          </>
        ) : null}
      </>
    );
  if (id === 'date_options')
    return (
      <>
        {(edit as FounderSettingEdit<'date_options'>).tiers.map((tier) =>
          tier.premium ? (
            <fieldset key={tier.tier} className="hs-stack">
              <legend>{words(tier.tier)}</legend>
              <Amount
                label="Premium on labour"
                unit="%"
                value={form.fields[`${tier.tier}.labour`]!}
                onChange={field(`${tier.tier}.labour`)}
              />
              <Amount
                label="Least premium"
                unit="£"
                value={form.fields[`${tier.tier}.min`]!}
                onChange={field(`${tier.tier}.min`)}
              />
              <Amount
                label="Most premium"
                unit="£"
                value={form.fields[`${tier.tier}.max`]!}
                onChange={field(`${tier.tier}.max`)}
              />
            </fieldset>
          ) : tier.tier === 'pick_a_day' ? null : (
            <Amount
              key={tier.tier}
              label={`${words(tier.tier)}: off labour`}
              unit="%"
              value={form.fields[`${tier.tier}.discount`]!}
              onChange={field(`${tier.tier}.discount`)}
            />
          ),
        )}
      </>
    );
  if (id === 'welcome_gift')
    return (
      <>
        {flag('enabled', 'Offer the welcome gift')}
        <Amount label="Smallest quote" unit="£" value={form.fields.min!} onChange={field('min')} />
        <Amount
          label="Longest gift job"
          unit="minutes"
          value={form.fields.minutes!}
          onChange={field('minutes')}
        />
      </>
    );
  if (id === 'service_options')
    return (
      <>
        {(edit as FounderSettingEdit<'service_options'>).options.map((o) => (
          <fieldset key={o.option} className="hs-stack">
            <legend>{words(o.option)}</legend>
            {flag(o.option, 'Offered')}
            <Amount
              label="Price"
              unit="£"
              value={form.fields[`${o.option}.price`]!}
              onChange={field(`${o.option}.price`)}
            />
            <Amount
              label="Plus"
              unit="%"
              value={form.fields[`${o.option}.percent`]!}
              onChange={field(`${o.option}.percent`)}
            />
          </fieldset>
        ))}
      </>
    );
  if (id === 'deposit')
    return (
      <>
        <Amount label="Deposit on labour" unit="%" value={form.fields.labour!} onChange={field('labour')} />
        <Amount
          label="Off for paying in full"
          unit="%"
          value={form.fields.payInFull!}
          onChange={field('payInFull')}
        />
      </>
    );
  if (id === 'pay_share')
    return (
      <Amount
        label="Handyman pay share of labour"
        unit="%"
        value={form.fields.share!}
        onChange={field('share')}
      />
    );
  if (id === 'service_area')
    return (
      <>
        <p className="hs-tiny">Tap the districts we work in.</p>
        <AreaMap
          chosen={(district) => form.flags[`d:${district}`] ?? false}
          toggle={(district) =>
            set((f) => ({
              ...f,
              flags: { ...f.flags, [`d:${district}`]: !(f.flags[`d:${district}`] ?? false) },
            }))
          }
        />
        <Field label="Other districts, not on the map (separated by commas)">
          <input
            className="hs-field"
            value={form.fields.extra!}
            onChange={(e) => field('extra')(e.target.value)}
          />
        </Field>
      </>
    );
  if (id === 'cancellation')
    return (
      <>
        <Field label="Free to cancel until this many hours before the booked day">
          <input
            className="hs-field"
            inputMode="numeric"
            value={form.fields.freeHours!}
            onChange={(e) => field('freeHours')(e.target.value)}
          />
        </Field>
        <Field label="After that">
          <select
            className="hs-field"
            value={form.fields.after!}
            onChange={(e) => field('after')(e.target.value)}
          >
            <option value="keep_deposit">The deposit is kept</option>
            <option value="keep_part">Part of the deposit is kept</option>
            <option value="refund_all">The deposit is refunded anyway</option>
          </select>
        </Field>
        {form.fields.after === 'keep_part' ? (
          <Amount label="Kept of the deposit" unit="£" value={form.fields.kept!} onChange={field('kept')} />
        ) : null}
      </>
    );
  if (id === 'emoji')
    return (
      <Field label="Emoji in the desk’s replies">
        <select
          className="hs-field"
          value={form.fields.style!}
          onChange={(e) => field('style')(e.target.value)}
        >
          <option value="friendly">A wave, a smile or a laugh where it fits</option>
          <option value="none">None at all</option>
        </select>
      </Field>
    );
  if (id === 'call_offer')
    return (
      <>
        <Field label="Offer a call">
          <select
            className="hs-field"
            value={form.fields.policy!}
            onChange={(e) => field('policy')(e.target.value)}
          >
            <option value="selective">Only where it helps</option>
            <option value="every_new_job">On every new job</option>
            <option value="on_request">Only when the customer asks</option>
          </select>
        </Field>
        <Amount
          label="A big job is one likely to cost more than"
          unit="£"
          value={form.fields.threshold!}
          onChange={field('threshold')}
        />
      </>
    );
  if (id === 'quote_call')
    return (
      <label className="hs-row">
        <input
          type="checkbox"
          checked={form.flags.enabled ?? false}
          onChange={(e) => set((f) => ({ ...f, flags: { ...f.flags, enabled: e.target.checked } }))}
        />
        <span>Big quotes offer a call with whoever is doing the job</span>
      </label>
    );
  return (
    <Amount label="Ben may refund on a job" unit="£" value={form.fields.limit!} onChange={field('limit')} />
  );
}

function Preview({ preview }: { preview: FounderSettingPreview }) {
  return (
    <section aria-label="What the change would do" className="hs-stack">
      {preview.changes.length ? (
        <KeyValue rows={preview.changes.map((c) => [c.label, `${c.before} → ${c.after}`])} />
      ) : (
        <p>Nothing would change.</p>
      )}
      {preview.quotes.length ? (
        <table aria-label="Prices before and after">
          <thead>
            <tr>
              <th scope="col">Quote</th>
              <th scope="col">Now</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {preview.quotes.map((q, i) => (
              <tr key={i}>
                <td>{q.title}</td>
                <td>{poundsLabel(q.beforePence)}</td>
                <td>{poundsLabel(q.afterPence)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {preview.notes.map((note) => (
        <p key={note} className="hs-tiny hs-mut">
          {note}
        </p>
      ))}
    </section>
  );
}

const failureWords = (error: unknown): string =>
  error instanceof ApiFailure && error.reason
    ? error.reason
    : error instanceof ApiFailure && error.code === 'stale_preview'
      ? 'The setting changed since the preview: preview it again.'
      : 'That did not go through. Try again.';

export function FounderSettingEditor({
  id,
  label,
  edit,
  signer = 'founder',
  onDone,
}: {
  id: FounderSettingEditId;
  label: string;
  edit: unknown;
  /** Who co-signs a change: none, Ben, or a second staff signer. */
  signer?: FounderSettingSigner;
  onDone: () => void;
}) {
  const revision = useRef(0);
  const [form, setForm] = useState(() => initialForm(id, edit));
  const [previewed, setPreviewed] = useState<{ value: unknown; preview: FounderSettingPreview } | null>(null);
  const [reason, setReason] = useState('');
  const preview = usePost('founderSettingPreview', { settingId: id }, []);
  const save = usePost('founderSettingSave', { settingId: id }, [
    'founderSettings',
    'founderView',
    'settingProposals',
  ]);
  const value = valueOf(id, edit, form);
  const set = (change: (f: Form) => Form) => {
    revision.current += 1;
    setForm(change);
    setPreviewed(null);
  };

  return (
    <form
      aria-label={`Change ${label.toLowerCase()}`}
      className="hs-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (value === null) return;
        const submittedRevision = revision.current;
        void preview.mutateAsync(value).then(
          (answer) => {
            if (revision.current === submittedRevision) setPreviewed({ value, preview: answer });
          },
          () => undefined,
        );
      }}
    >
      <Fields id={id} edit={edit} form={form} set={set} />
      {value === null ? <p className="hs-tiny">Every amount must be a number.</p> : null}
      <div className="hs-row">
        <Button type="submit" variant="slate" block={false} disabled={value === null || preview.isPending}>
          Preview the change
        </Button>
        <Button type="button" variant="ghost" block={false} onClick={onDone}>
          Cancel
        </Button>
      </div>
      {preview.isError && !previewed ? (
        <p role="alert" className="hs-alert">
          {failureWords(preview.error)}
        </p>
      ) : null}
      {previewed ? (
        <>
          <Preview preview={previewed.preview} />
          <Field label="Why (optional, kept with the change)">
            <input
              className="hs-field"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Button
            type="button"
            block={false}
            disabled={save.isPending || !previewed.preview.changes.length}
            onClick={() =>
              void save
                .mutateAsync({
                  edit: previewed.value,
                  previewKey: previewed.preview.previewKey,
                  ...(reason.trim() ? { reason: reason.trim() } : {}),
                })
                .then(onDone, () => undefined)
            }
          >
            {signer === 'ben'
              ? 'Send to Ben to co-sign'
              : signer === 'second_signer'
                ? 'Send for a second signer'
                : 'Make it live'}
          </Button>
          {signer !== 'founder' ? (
            <p className="hs-tiny hs-mut">
              It goes live once{' '}
              {signer === 'ben'
                ? 'Ben co-signs it'
                : 'another member of staff who can change settings co-signs it'}
              .
            </p>
          ) : null}
          {save.isError ? (
            <p role="alert" className="hs-alert">
              {failureWords(save.error)}
            </p>
          ) : null}
        </>
      ) : null}
    </form>
  );
}
