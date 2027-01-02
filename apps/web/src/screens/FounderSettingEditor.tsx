/**
 * Changing one founder setting: its fields within their guardrails, then what the change would do
 * (each part before and after, recent quotes re-priced where a price moves), and only then the
 * change itself, with a reason if the founder gives one. A change goes live only as previewed: if
 * the value or the setting moved since, the preview is asked for again.
 */
import {
  POSTCODE_DISTRICT_PATTERN,
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QUOTE_PAGE_TEST_WORDS,
  WEBSITE_PAGE_TESTS,
  WEBSITE_PAGE_TEST_WORDS,
  type FounderSettingEdit,
  type FounderSettingEditId,
  type FounderSettingPreview,
  type FounderSettingSigner,
} from '@handy-os/contracts';
import { Button, KeyValue } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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

function initialForm(id: FounderSettingEditId, edit: unknown, prepared: unknown): Form {
  const fields: Record<string, string> = {};
  const flags: Record<string, boolean> = {};
  if (id === 'price_card') {
    const e = edit as FounderSettingEdit<'price_card'>;
    fields.hourly = asPounds(e.hourlyPence);
    fields.minimum = asPounds(e.minimumChargePence);
    fields.markup = String(e.materialsMarkupPercent);
    fields.tvMinimum = asPounds(e.tvMountMinimumPence);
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
  } else if (id === 'quote_page') {
    const e = edit as FounderSettingEdit<'quote_page'>;
    flags.readyToPay = e.readyToPay;
    flags.priorityRow = e.priorityRow;
    fields.extras = e.extrasOffered;
    fields.preset = e.dayPreset;
    fields.ways = e.ways;
  } else if (id === 'quote_page_tests') {
    Object.assign(flags, edit as FounderSettingEdit<'quote_page_tests'>);
  } else if (id === 'website_page_tests') {
    const e = edit as FounderSettingEdit<'website_page_tests'>;
    for (const test of WEBSITE_PAGE_TESTS) {
      fields[`${test}.state`] = e[test].state;
      fields[`${test}.share`] = String(e[test].share);
      fields[`${test}.lockedTo`] = e[test].lockedTo;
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
    const areas = (edit as FounderSettingEdit<'service_area'>).areas;
    areas.forEach((area, i) => {
      fields[`a${i}.name`] = area.name;
      fields[`a${i}.districts`] = area.districts.join(', ');
      fields[`a${i}.places`] = area.places.join(', ');
    });
    fields.areas = areas.map((_, i) => String(i)).join(',');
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
  } else if (id === 'growth_drafts') {
    flags.enabled = (edit as FounderSettingEdit<'growth_drafts'>).enabled;
  } else if (id === 'growth_treg_cap') {
    fields.usd = asPounds(Math.round((edit as FounderSettingEdit<'growth_treg_cap'>).usd * 100));
  } else if (id === 'review_link') {
    // The server prepares the business's own profile address; without one the saved link is edited.
    fields.url =
      (prepared as FounderSettingEdit<'review_link'> | null | undefined)?.url ??
      (edit as FounderSettingEdit<'review_link'>).url;
  } else if (id === 'ring_line') {
    fields.line = asPounds((edit as FounderSettingEdit<'ring_line'>).pence);
  } else if (id === 'spam_floor') {
    fields.percent = String((edit as FounderSettingEdit<'spam_floor'>).percent);
  } else if (id === 'allocation') {
    const e = edit as FounderSettingEdit<'allocation'>;
    fields.strategy = e.strategy;
    fields.headStart = String(e.headStartMinutes);
    fields.lateHandback = e.lateHandback;
  } else if (id === 'tailoring') {
    flags.enabled = (edit as FounderSettingEdit<'tailoring'>).enabled;
    fields.percent = String((edit as FounderSettingEdit<'tailoring'>).standardPercent);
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
    const [hourly, minimum, markup, tvMinimum] = [
      toPence(fields.hourly!),
      toPence(fields.minimum!),
      toWhole(fields.markup!),
      toPence(fields.tvMinimum!),
    ];
    const emergency = flags.emergency
      ? {
          hourlyPence: toPence(fields.emergencyHourly!),
          minimumChargePence: toPence(fields.emergencyMinimum!),
        }
      : null;
    return all(
      {
        hourlyPence: hourly,
        minimumChargePence: minimum,
        materialsMarkupPercent: markup,
        tvMountMinimumPence: tvMinimum,
        emergency,
      },
      [hourly, minimum, markup, tvMinimum, emergency?.hourlyPence ?? 0, emergency?.minimumChargePence ?? 0],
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
  if (id === 'quote_page')
    return {
      readyToPay: flags.readyToPay ?? false,
      extrasOffered: fields.extras,
      dayPreset: fields.preset,
      priorityRow: flags.priorityRow ?? false,
      ways: fields.ways,
    };
  if (id === 'quote_page_tests')
    return {
      page: flags.page ?? false,
      defaultDay: flags.defaultDay ?? false,
      barTheme: flags.barTheme ?? false,
      giftCard: flags.giftCard ?? false,
    };
  if (id === 'website_page_tests') {
    const shares = WEBSITE_PAGE_TESTS.map((test) => toWhole(fields[`${test}.share`]!));
    const entry = (test: (typeof WEBSITE_PAGE_TESTS)[number], share: number | null) => ({
      state: fields[`${test}.state`],
      share,
      lockedTo: fields[`${test}.lockedTo`],
    });
    return all(
      {
        home: entry('home', shares[0]!),
        city: entry('city', shares[1]!),
        service: entry('service', shares[2]!),
      },
      shares,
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
    const areas = areaRows(fields).map((row) => ({
      name: fields[`${row}.name`]!.trim(),
      districts: districtsOf(fields[`${row}.districts`]!),
      places: [
        ...new Set(
          fields[`${row}.places`]!.split(/[,\n]+/)
            .map((p) => p.trim().replace(/\s+/g, ' '))
            .filter(Boolean),
        ),
      ],
    }));
    return areas.length && areas.every((area) => area.name && area.districts?.length) ? { areas } : null;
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
  if (id === 'growth_drafts') return { enabled: flags.enabled ?? false };
  if (id === 'growth_treg_cap') {
    const cents = toPence(fields.usd!);
    return all({ usd: (cents ?? 0) / 100 }, [cents]);
  }
  if (id === 'review_link') return { url: fields.url!.trim() };
  if (id === 'ring_line') {
    const line = toPence(fields.line!);
    return all({ pence: line }, [line]);
  }
  if (id === 'spam_floor') {
    const percent = toWhole(fields.percent!);
    return all({ percent }, [percent]);
  }
  if (id === 'allocation') {
    const headStart = toWhole(fields.headStart!);
    return all(
      { strategy: fields.strategy, headStartMinutes: headStart, lateHandback: fields.lateHandback },
      [headStart],
    );
  }
  if (id === 'tailoring') {
    const standardPercent = toWhole(fields.percent!);
    return all({ enabled: flags.enabled ?? false, standardPercent }, [standardPercent]);
  }
  const limit = toPence(fields.limit!);
  return all({ pence: limit }, [limit]);
}

/** The areas the form holds, by their row keys ("a0", "a1"), in order. */
const areaRows = (fields: Record<string, string>) =>
  (fields.areas ?? '')
    .split(',')
    .filter(Boolean)
    .map((i) => `a${i}`);

/**
 * Districts as typed: separated by commas or spaces, a run as "DE21-DE24" or "DE21 to DE24". Null
 * when one is not a district, or a run is not one district's letters counting up.
 */
function districtsOf(text: string): string[] | null {
  const out: string[] = [];
  const tokens = text
    .toUpperCase()
    .replace(/\s*(?:\bTO\b|-)\s*/g, '-')
    .split(/[\s,;]+|\bAND\b/)
    .map((t) => t.trim())
    .filter(Boolean);
  for (const token of tokens) {
    const run = /^([A-Z]{1,2})(\d{1,2})-([A-Z]{1,2})(\d{1,2})$/.exec(token);
    if (run) {
      const [, from, start, to, end] = run;
      if (from !== to || Number(end) < Number(start)) return null;
      for (let n = Number(start); n <= Number(end); n += 1) out.push(`${from}${n}`);
    } else if (POSTCODE_DISTRICT_PATTERN.test(token)) out.push(token);
    else return null;
  }
  return [...new Set(out)];
}

/** One area of the service area: its name, its postcode districts and the places in it. */
function AreaFields({
  row,
  form,
  field,
  remove,
}: {
  row: string;
  form: Form;
  field: (name: string) => (text: string) => void;
  remove: (() => void) | null;
}) {
  const name = form.fields[`${row}.name`] ?? '';
  const districts = form.fields[`${row}.districts`] ?? '';
  const badDistricts = districts.trim() !== '' && districtsOf(districts) === null;
  return (
    <fieldset className="hs-stack" aria-label={name ? `Area ${name}` : 'New area'}>
      <legend>{name || 'New area'}</legend>
      <Field label="Area name, as customers say it">
        <input
          className="hs-field"
          value={name}
          maxLength={60}
          onChange={(e) => field(`${row}.name`)(e.target.value)}
        />
      </Field>
      <Field label="Postcode districts (commas between, a run as DE21-DE24)">
        <textarea
          className="hs-field"
          rows={2}
          value={districts}
          aria-invalid={badDistricts}
          autoCapitalize="characters"
          onChange={(e) => field(`${row}.districts`)(e.target.value)}
        />
      </Field>
      {badDistricts ? (
        <p className="hs-tiny" role="alert">
          A district is an outward code such as NG7 or DE23.
        </p>
      ) : null}
      <Field label="Towns, villages and neighbourhoods (commas between)">
        <textarea
          className="hs-field"
          rows={3}
          value={form.fields[`${row}.places`] ?? ''}
          onChange={(e) => field(`${row}.places`)(e.target.value)}
        />
      </Field>
      {remove ? (
        <div className="hs-row">
          <Button type="button" variant="ghost" block={false} onClick={remove}>
            Remove {name || 'this area'}
          </Button>
        </div>
      ) : null}
    </fieldset>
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
    <label key={name} className="hs-row">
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
        <Amount
          label="TV mounting minimum"
          unit="£"
          value={form.fields.tvMinimum!}
          onChange={field('tvMinimum')}
        />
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
  if (id === 'quote_page_tests')
    return (
      <>{QUOTE_PAGE_EXPERIMENT_NAMES.map((test) => flag(test, `Run: ${QUOTE_PAGE_TEST_WORDS[test]}`))}</>
    );
  if (id === 'website_page_tests')
    return (
      <>
        {WEBSITE_PAGE_TESTS.map((test) => (
          <fieldset key={test} className="hs-stack">
            <legend>{WEBSITE_PAGE_TEST_WORDS[test]}</legend>
            <Field label="State">
              <select
                className="hs-field"
                value={form.fields[`${test}.state`]!}
                onChange={(e) => field(`${test}.state`)(e.target.value)}
              >
                <option value="off">Off: everyone sees the standard page</option>
                <option value="running">Running: new visitors are split</option>
                <option value="locked">Locked: everyone sees the page chosen below</option>
              </select>
            </Field>
            {form.fields[`${test}.state`] === 'running' ? (
              <Amount
                label="New visitors shown the price-first page"
                unit="%"
                value={form.fields[`${test}.share`]!}
                onChange={field(`${test}.share`)}
              />
            ) : null}
            {form.fields[`${test}.state`] === 'locked' ? (
              <Field label="Page every visitor sees">
                <select
                  className="hs-field"
                  value={form.fields[`${test}.lockedTo`]!}
                  onChange={(e) => field(`${test}.lockedTo`)(e.target.value)}
                >
                  <option value="price-first">The price-first page</option>
                  <option value="standard">The standard page</option>
                </select>
              </Field>
            ) : null}
          </fieldset>
        ))}
      </>
    );
  if (id === 'quote_page')
    return (
      <>
        <Field label="Ways to book on the price card">
          <select
            className="hs-field"
            value={form.fields.ways!}
            onChange={(e) => field('ways')(e.target.value)}
          >
            <option value="three_ways">Three ways: Let us pick, Pick a day, Priority</option>
            <option value="one_book">One Book on the day already chosen</option>
          </select>
        </Field>
        {flag('readyToPay', 'Book opens one ready-to-pay sheet (off: the two panels used before)')}
        <Field label="Extras offered before paying">
          <select
            className="hs-field"
            value={form.fields.extras!}
            onChange={(e) => field('extras')(e.target.value)}
          >
            <option value="one_then_after">One suggested extra</option>
            <option value="all_before">Every extra on offer</option>
            <option value="after_only">None</option>
          </select>
        </Field>
        <Field label="Day already chosen">
          <select
            className="hs-field"
            value={form.fields.preset!}
            onChange={(e) => field('preset')(e.target.value)}
          >
            <option value="soonest_cheaper">The soonest cheaper day</option>
            <option value="soonest_standard">The soonest day at the standard price</option>
          </select>
        </Field>
        {flag('priorityRow', 'Priority has a row of its own in the sheet')}
        <p className="hs-tiny">
          Ways to book works with or without the sheet. With the sheet on, the extras setting also decides
          which extras the price card offers. Without it, the extras, the day already chosen and the Priority
          row wait.
        </p>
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
  if (id === 'service_area') {
    const rows = areaRows(form.fields);
    const next = Math.max(-1, ...rows.map((row) => Number(row.slice(1)))) + 1;
    return (
      <>
        <p className="hs-tiny">
          Each area holds its postcode districts and the places in it, so the desk can answer a postcode or a
          place name.
        </p>
        {rows.map((row) => (
          <AreaFields
            key={row}
            row={row}
            form={form}
            field={field}
            remove={
              rows.length > 1
                ? () =>
                    set((f) => ({
                      ...f,
                      fields: {
                        ...f.fields,
                        areas: areaRows(f.fields)
                          .filter((r) => r !== row)
                          .map((r) => r.slice(1))
                          .join(','),
                      },
                    }))
                : null
            }
          />
        ))}
        <div className="hs-row">
          <Button
            type="button"
            variant="ghost"
            block={false}
            onClick={() =>
              set((f) => ({
                ...f,
                fields: {
                  ...f.fields,
                  [`a${next}.name`]: '',
                  [`a${next}.districts`]: '',
                  [`a${next}.places`]: '',
                  areas: [...areaRows(f.fields).map((r) => r.slice(1)), String(next)].join(','),
                },
              }))
            }
          >
            Add an area
          </Button>
        </div>
      </>
    );
  }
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
            <option value="selective">Only when chat can't get there</option>
            <option value="every_new_job">On every new job</option>
            <option value="on_request">Only when the customer asks</option>
          </select>
        </Field>
        <Amount
          label="A quote from this amount offers a call"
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
        <span>Big quotes offer a call</span>
      </label>
    );
  if (id === 'growth_drafts')
    return (
      <label className="hs-row">
        <input
          type="checkbox"
          checked={form.flags.enabled ?? false}
          onChange={(e) => set((f) => ({ ...f, flags: { ...f.flags, enabled: e.target.checked } }))}
        />
        <span>Draft a page and an offer each week for my yes</span>
      </label>
    );
  if (id === 'growth_treg_cap')
    return (
      <Field label="Most a month of calls through the treg caller may cost (US dollars, 0 to 50; 0 sends none; the Maps rank check is not one of them)">
        <input
          className="hs-field"
          inputMode="decimal"
          value={form.fields.usd!}
          onChange={(e) => field('usd')(e.target.value)}
        />
      </Field>
    );
  if (id === 'review_link')
    return (
      <Field label="Where happy customers are sent to review you (an https address; empty for none)">
        <input
          className="hs-field"
          type="url"
          inputMode="url"
          value={form.fields.url!}
          onChange={(e) => field('url')(e.target.value)}
        />
      </Field>
    );
  if (id === 'ring_line')
    return (
      <Amount
        label="Ben rings once when a customer hesitates over a quote from (0 for nobody)"
        unit="£"
        value={form.fields.line!}
        onChange={field('line')}
      />
    );
  if (id === 'spam_floor')
    return (
      <Amount
        label="Tag a stranger as spam when the desk is at least this sure"
        unit="%"
        value={form.fields.percent!}
        onChange={field('percent')}
      />
    );
  if (id === 'allocation')
    return (
      <>
        <Field label="Who gets a booked day">
          <select
            className="hs-field"
            value={form.fields.strategy!}
            onChange={(e) => field('strategy')(e.target.value)}
          >
            <option value="as_built">As built: the nearest handyman who is free (the way back)</option>
            <option value="full_days">Full days: the handyman whose day it fills best</option>
            <option value="short_drives">Short drives: the least added driving</option>
            <option value="soonest">Soonest: the earliest day, then the best fit</option>
            <option value="fair_share">Fair share: the handyman longest without a job</option>
          </select>
        </Field>
        <Amount
          label="Head start for the best-placed handyman on the Feed"
          unit="minutes"
          value={form.fields.headStart!}
          onChange={field('headStart')}
        />
        <Field label="A hand-back inside 48 hours">
          <select
            className="hs-field"
            value={form.fields.lateHandback!}
            onChange={(e) => field('lateHandback')(e.target.value)}
          >
            <option value="last_in_line">Puts him last in line for 7 days; he stays bookable</option>
            <option value="bar">Bars him for 7 days</option>
          </select>
        </Field>
      </>
    );
  if (id === 'tailoring')
    return (
      <>
        <label className="hs-row">
          <input
            type="checkbox"
            checked={form.flags.enabled ?? false}
            onChange={(e) => set((f) => ({ ...f, flags: { ...f.flags, enabled: e.target.checked } }))}
          />
          <span>Compare today&apos;s tailoring against a standard version</span>
        </label>
        <Amount
          label="New customers who see the standard version"
          unit="%"
          value={form.fields.percent!}
          onChange={field('percent')}
        />
      </>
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
  prepared,
  onDone,
}: {
  id: FounderSettingEditId;
  label: string;
  edit: unknown;
  /** Who co-signs a change: none, Ben, or a second staff signer. */
  signer?: FounderSettingSigner;
  /** A change the server has ready for this business: the form opens holding it, already previewed. */
  prepared?: unknown;
  onDone: () => void;
}) {
  const revision = useRef(0);
  const [form, setForm] = useState(() => initialForm(id, edit, prepared));
  const [previewed, setPreviewed] = useState<{ value: unknown; preview: FounderSettingPreview } | null>(null);
  const [reason, setReason] = useState('');
  const preview = usePost('founderSettingPreview', { settingId: id }, []);
  const save = usePost('founderSettingSave', { settingId: id }, [
    'founderSettings',
    'founderView',
    'founderBookings',
    'settingProposals',
  ]);
  const value = valueOf(id, edit, form);
  const askPreview = (asked: unknown, submittedRevision: number) =>
    preview.mutateAsync(asked).then(
      (answer) => {
        if (revision.current === submittedRevision) setPreviewed({ value: asked, preview: answer });
      },
      () => undefined,
    );
  // Only as the form opens: a later edit goes through the form's own Preview button.
  useEffect(() => {
    const ready = prepared ? valueOf(id, edit, initialForm(id, edit, prepared)) : null;
    if (ready !== null) void askPreview(ready, revision.current);
  }, []);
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
        void askPreview(value, revision.current);
      }}
    >
      <Fields id={id} edit={edit} form={form} set={set} />
      {value === null ? (
        <p className="hs-tiny">
          {id === 'service_area'
            ? 'Every area needs a name and at least one postcode district.'
            : 'Every amount must be a number.'}
        </p>
      ) : null}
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
