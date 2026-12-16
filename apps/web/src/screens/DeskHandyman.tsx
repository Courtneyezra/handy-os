/**
 * Ben adds a handyman and looks after him: who he is, what he does and where (what the matcher
 * reads), his sign-in invitation, the business's number his customers reach him on, and stopping or
 * restarting his work. Adding one makes his party, gives him the handyman's role and his profile in
 * one step (`deskAddHandyman`); his invitation goes to his phone through the outbound gate with a
 * link that signs him in on it. His working days are his to set once he is in. Ben also vets him
 * for jobs here (`deskHandymanVetting`): approved, and insured until a day. Without both he is shown
 * no jobs, and the page says so.
 */
import {
  HANDYMAN_SCENE_SLOTS,
  HANDYMAN_SKILLS,
  type HandymanSceneSlot,
  type AddHandymanRequest,
  type DeskHandyman,
  type HandymanDetails,
  type HandymanInvitationView,
  type HandymanInviteChannel,
} from '@handy-os/contracts';
import { Avatar, Button, Chip, initialsOf } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNow } from '../lib/clock';
import { Link, useLocation } from 'wouter';
import { refusalOf, useApiClient, usePost, useRoute } from '../api/hooks';
import { uploadHandymanPhoto } from '../lib/files';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { MaskedNumberForm, phoneWords } from './DeskHandymen';
import { DeskTabs } from './DeskTabs';
import {
  CHANNEL_WORDS,
  dateWords,
  dayWords,
  jobsStanding,
  jobsStandingLabels,
  jobsStandingWords,
  loginWords,
  notSentWords,
  tradeWords,
} from './handymanWords';

/** What an add or a change reads again: the handymen, and the payouts and jobs that name them. */
const CHANGES = ['deskHandymen', 'deskJobMoney', 'deskPayouts', 'deskPayoutRuns', 'deskJobs'] as const;

/** Where the add leaves what became of the invitation, for his page to say. One cache per sign-in. */
const addedKey = (partyId: string) => ['handymanAdded', partyId] as const;

const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  mobile_invalid: "That isn't a mobile number Handy can text. Check it and try again.",
  mobile_taken: "That number is already someone's in Handy.",
  email_invalid: "That isn't an email address. Check it, or leave it empty.",
  email_taken: "That email address is already someone's in Handy.",
  base_unplaced: "Handy can't place that postcode's district yet. Give his base as a map point.",
  not_allowed_in_staging:
    'This is the staging system: only the allowlisted test numbers and addresses can be added.',
};

interface Values {
  name: string;
  mobile: string;
  email: string;
  skills: string[];
  basePostcode: string;
  radius: string;
  ownRates: boolean;
  hourly: string;
  minimum: string;
  markup: string;
  latitude: string;
  longitude: string;
  intro: string;
}

const pounds = (pence: number) => (pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2));

function valuesOf(person: DeskHandyman | null): Values {
  return {
    name: person?.name ?? '',
    mobile: person?.mobile ?? '',
    email: person?.email ?? '',
    skills: [...(person?.skills ?? [])],
    basePostcode: person?.basePostcode ?? '',
    radius: String(person?.radiusMiles ?? 15),
    ownRates: Boolean(person?.rates),
    hourly: person?.rates ? pounds(person.rates.hourlyPence) : '',
    minimum: person?.rates ? pounds(person.rates.minimumChargePence) : '',
    markup: person?.rates ? String(person.rates.materialsMarkupBps / 100) : '',
    latitude: person?.basePoint ? String(person.basePoint.latitude) : '',
    longitude: person?.basePoint ? String(person.basePoint.longitude) : '',
    intro: person?.intro ?? '',
  };
}

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const MONEY = /^\d+(\.\d{1,2})?$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/** The details as the API takes them, or what is wrong with them. */
function detailsOf(
  values: Values,
  needsPoint: boolean,
  person: DeskHandyman | null,
): HandymanDetails | string {
  if (!values.name.trim()) return 'Give his name.';
  if (!values.mobile.trim()) return 'Give his mobile number.';
  if (!values.skills.length) return 'Tick at least one trade.';
  if (!values.basePostcode.trim()) return 'Give the postcode he sets out from.';
  const radius = Number(values.radius);
  if (!(Number.isFinite(radius) && radius > 0 && radius <= 100))
    return 'Give how far he travels: more than 0 and up to 100 miles.';
  let rates: HandymanDetails['rates'] = null;
  if (values.ownRates) {
    if (![values.hourly, values.minimum, values.markup].every((v) => MONEY.test(v.trim())))
      return 'Give his hourly rate and minimum charge in pounds, and his materials markup as a percentage.';
    const hourlyPence = Math.round(Number(values.hourly) * 100);
    if (hourlyPence <= 0) return 'His hourly rate must be more than nothing.';
    const materialsMarkupBps = Math.round(Number(values.markup) * 100);
    if (materialsMarkupBps > 20_000) return 'His materials markup is at most 200%.';
    rates = { hourlyPence, minimumChargePence: Math.round(Number(values.minimum) * 100), materialsMarkupBps };
  }
  let basePoint: HandymanDetails['basePoint'];
  if (needsPoint) {
    const latitude = Number(values.latitude);
    const longitude = Number(values.longitude);
    if (
      !NUMBER.test(values.latitude.trim()) ||
      !NUMBER.test(values.longitude.trim()) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    )
      return 'Give his base as a latitude and a longitude, from a map.';
    basePoint = { latitude, longitude };
  }
  const intro = values.intro.trim();
  if (intro.length > 400) return 'His introduction is at most 400 characters.';
  // Sent only when it changed: absent keeps what is held.
  const introChanged = person !== null && intro !== (person.intro ?? '');
  return {
    name: values.name.trim(),
    mobile: values.mobile.trim(),
    email: values.email.trim() || null,
    skills: HANDYMAN_SKILLS.filter((skill) => values.skills.includes(skill)),
    basePostcode: values.basePostcode.trim().toUpperCase(),
    ...(basePoint ? { basePoint } : {}),
    radiusMiles: radius,
    rates,
    ...(introChanged ? { intro: intro || null } : {}),
  };
}

/**
 * His photo, as Ben sets it: his face wherever Handy shows him, on his quotes, the desk's lists and
 * the handymen's feed. Initials stand in until there is one. It uploads on its own.
 */
function PhotoField({ person }: { person: DeskHandyman }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type.toLowerCase())) return setSaid('Choose a JPEG, PNG or WebP photo.');
    if (file.size > 8 * 1024 * 1024) return setSaid('That photo is over 8 MB. Choose a smaller one.');
    setBusy(true);
    setSaid(null);
    void uploadHandymanPhoto(client, person.partyId, file)
      .then(() => queries.invalidateQueries({ queryKey: ['deskHandymen'] }))
      .then(() => setSaid('His photo is saved.'))
      .catch(() => setSaid('The photo was not saved. Try again.'))
      .finally(() => setBusy(false));
  };

  return (
    <fieldset className="hs-stack">
      <legend>Photo</legend>
      <Muted>His face wherever Handy shows him. His initials stand in until you set one.</Muted>
      <div className="hs-row">
        {person.photoUrl ? (
          <img
            src={person.photoUrl}
            alt={`Photo of ${person.name}`}
            width={64}
            height={64}
            style={{ borderRadius: '50%', objectFit: 'cover', flex: 'none' }}
          />
        ) : (
          <Avatar initials={initialsOf(person.name)} size={64} />
        )}
        <label className="hs-stack">
          {person.photoUrl ? 'Replace photo' : 'Choose photo'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
      </div>
      {said && <p role="status">{said}</p>}
    </fieldset>
  );
}

/** His introduction as the customer's quote page shows it, beside his photo. */
function QuotePageFields({
  person,
  intro,
  onIntro,
}: {
  person: DeskHandyman;
  intro: string;
  onIntro: (value: string) => void;
}) {
  const first = person.name.trim().split(/\s+/)[0] ?? person.name;

  return (
    <fieldset className="hs-stack">
      <legend>Quote page</legend>
      <Muted>What the customer sees of him on their quote.</Muted>
      <label className="hs-stack">
        Introduction
        <textarea
          className="hs-field"
          rows={4}
          maxLength={400}
          value={intro}
          onChange={(event) => onIntro(event.target.value)}
        />
      </label>
      <Muted>Two or three sentences the customer reads on their quote. {intro.length} of 400.</Muted>
      <div className="hs-card hs-stack" aria-label="How the customer sees him">
        <div className="hs-row">
          <Avatar initials={initialsOf(person.name)} photoUrl={person.photoUrl} size={40} />
          <b>{first}</b>
        </div>
        <p className="hs-tiny">{intro.trim() || 'No introduction yet.'}</p>
      </div>
      <SceneImages person={person} first={first} />
    </fieldset>
  );
}

/** What each scene is for, as Ben reads it. */
const SCENE_WORDS: Record<HandymanSceneSlot, string> = {
  banner: 'Banner',
  guarantee: 'Guarantee',
  estimator: 'Looking over the job',
  bathroom: 'Bathroom',
  fence: 'Fence and garden',
  flatpack: 'Furniture',
  gutter: 'Gutters',
  light: 'Electrical',
  painting: 'Painting',
  plumbing: 'Plumbing',
  tiling: 'Tiling',
  'tv-mount': 'TV mounting',
};

/**
 * His quote-page scenes: pictures of him at work in the house style. The quote page heads itself
 * with the one for the quote's kind of work, else his banner; the banner and guarantee scenes sit by
 * "Meet your handyman" and the guarantee.
 */
function SceneImages({ person, first }: { person: DeskHandyman; first: string }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [busy, setBusy] = useState<HandymanSceneSlot | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const held = person.sceneUrls ?? {};
  const count = HANDYMAN_SCENE_SLOTS.filter((slot) => held[slot]).length;

  const choose = (slot: HandymanSceneSlot, file: File | undefined) => {
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type.toLowerCase())) return setSaid('Choose a JPEG, PNG or WebP picture.');
    if (file.size > 8 * 1024 * 1024) return setSaid('That picture is over 8 MB. Choose a smaller one.');
    setBusy(slot);
    setSaid(null);
    void uploadHandymanPhoto(client, person.partyId, file, slot)
      .then(() => queries.invalidateQueries({ queryKey: ['deskHandymen'] }))
      .then(() => setSaid(`${SCENE_WORDS[slot]} saved.`))
      .catch(() => setSaid(`${SCENE_WORDS[slot]} was not saved. Try again.`))
      .finally(() => setBusy(null));
  };

  return (
    <div className="hs-stack" aria-label="Quote page scenes">
      <b>Scenes</b>
      <Muted>
        {first} at work, in the house style. The quote shows the one for its kind of work. {count} of{' '}
        {HANDYMAN_SCENE_SLOTS.length} set.
      </Muted>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 8 }}>
        {HANDYMAN_SCENE_SLOTS.map((slot) => (
          <label
            key={slot}
            className="hs-stack"
            style={{ gap: 4, position: 'relative', cursor: busy ? 'wait' : 'pointer' }}
          >
            {held[slot] ? (
              <img
                src={held[slot]}
                alt={`${SCENE_WORDS[slot]} scene of ${first}`}
                style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 8 }}
              />
            ) : (
              <span
                style={{
                  width: '100%',
                  aspectRatio: '1',
                  borderRadius: 8,
                  border: '1px dashed currentColor',
                  opacity: 0.5,
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                {busy === slot ? 'Saving' : 'Add'}
              </span>
            )}
            <span className="hs-tiny">{SCENE_WORDS[slot]}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-label={`${held[slot] ? 'Replace' : 'Choose'} ${SCENE_WORDS[slot].toLowerCase()} scene`}
              disabled={busy !== null}
              style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
              onChange={(event) => {
                choose(slot, event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
        ))}
      </div>
      {said && <p role="status">{said}</p>}
    </div>
  );
}

type Invite = HandymanInviteChannel | 'none';

function HandymanForm({
  person,
  label,
  submitLabel,
  withInvite,
  pending,
  onSave,
}: {
  person: DeskHandyman | null;
  label: string;
  submitLabel: string;
  withInvite: boolean;
  pending: boolean;
  onSave: (details: HandymanDetails, invite: HandymanInviteChannel | null) => Promise<string | null>;
}) {
  const [values, setValues] = useState(() => valuesOf(person));
  const [invite, setInvite] = useState<Invite>('sms');
  const [needsPoint, setNeedsPoint] = useState(Boolean(person?.basePoint));
  const [said, setSaid] = useState<string | null>(null);
  const set = (field: keyof Values) => (event: { target: { value: string } }) =>
    setValues((held) => ({ ...held, [field]: event.target.value }));

  const submit = () => {
    const details = detailsOf(values, needsPoint, person);
    if (typeof details === 'string') return setSaid(details);
    setSaid(null);
    void onSave(details, invite === 'none' ? null : invite)
      .then((done) => setSaid(done))
      .catch((error: unknown) => {
        const refusal = refusalOf(error);
        if (refusal === 'base_unplaced') setNeedsPoint(true);
        setSaid(
          (refusal && REFUSAL_WORDS[refusal]) ?? 'His details were not saved. Check them and try again.',
        );
      });
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) submit();
      }}
    >
      {person && <PhotoField person={person} />}
      <label className="hs-stack">
        Name
        <input className="hs-field" autoComplete="off" value={values.name} onChange={set('name')} />
      </label>
      <label className="hs-stack">
        Mobile
        <input
          className="hs-field"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={values.mobile}
          onChange={set('mobile')}
        />
      </label>
      <label className="hs-stack">
        Email (optional)
        <input
          className="hs-field"
          type="email"
          autoComplete="off"
          value={values.email}
          onChange={set('email')}
        />
      </label>
      {person?.email ? <Muted>An email can be changed, not removed.</Muted> : null}
      <fieldset className="hs-stack">
        <legend>Trades</legend>
        <Muted>He is offered a job only when he has every trade it needs.</Muted>
        {HANDYMAN_SKILLS.map((skill) => (
          <label key={skill} className="hs-row">
            <input
              type="checkbox"
              checked={values.skills.includes(skill)}
              onChange={(event) => {
                const { checked } = event.target;
                setValues((held) => ({
                  ...held,
                  skills: checked
                    ? [...held.skills, skill]
                    : held.skills.filter((each: string) => each !== skill),
                }));
              }}
            />
            {tradeWords(skill)}
          </label>
        ))}
        <Muted>
          Until he answers for each, a quote for windows, appliances, paving and decking, or garden buildings
          is also offered to a handyman who has Unplaced work ticked, even with that trade unticked.
        </Muted>
      </fieldset>
      <label className="hs-stack">
        Base postcode
        <input
          className="hs-field"
          autoComplete="off"
          value={values.basePostcode}
          onChange={(event) => {
            setValues((held) => ({ ...held, basePostcode: event.target.value, latitude: '', longitude: '' }));
            setNeedsPoint(false);
          }}
        />
      </label>
      {needsPoint && (
        <>
          <label className="hs-stack">
            Base latitude
            <input
              className="hs-field"
              inputMode="decimal"
              value={values.latitude}
              onChange={set('latitude')}
            />
          </label>
          <label className="hs-stack">
            Base longitude
            <input
              className="hs-field"
              inputMode="decimal"
              value={values.longitude}
              onChange={set('longitude')}
            />
          </label>
        </>
      )}
      <label className="hs-stack">
        Travel radius (miles)
        <input className="hs-field" inputMode="decimal" value={values.radius} onChange={set('radius')} />
      </label>
      {person?.rates ? (
        <Muted>His own rates. Once set they can be changed, not removed.</Muted>
      ) : (
        <label className="hs-row">
          <input
            type="checkbox"
            checked={values.ownRates}
            onChange={(event) => {
              const { checked } = event.target;
              setValues((held) => ({ ...held, ownRates: checked }));
            }}
          />
          His own rates
        </label>
      )}
      {values.ownRates ? (
        <>
          <label className="hs-stack">
            Hourly rate (£)
            <input className="hs-field" inputMode="decimal" value={values.hourly} onChange={set('hourly')} />
          </label>
          <label className="hs-stack">
            Minimum charge (£)
            <input
              className="hs-field"
              inputMode="decimal"
              value={values.minimum}
              onChange={set('minimum')}
            />
          </label>
          <label className="hs-stack">
            Materials markup (%)
            <input className="hs-field" inputMode="decimal" value={values.markup} onChange={set('markup')} />
          </label>
        </>
      ) : (
        <Muted>His quotes are priced at the business&apos;s rates.</Muted>
      )}
      {person && (
        <QuotePageFields
          person={person}
          intro={values.intro}
          onIntro={(value) => setValues((held) => ({ ...held, intro: value }))}
        />
      )}
      {withInvite && (
        <fieldset className="hs-stack">
          <legend>Send his sign-in invitation</legend>
          {(
            [
              ['sms', 'By text message'],
              ['whatsapp', 'By WhatsApp'],
              ['none', 'Not yet'],
            ] as const
          ).map(([value, words]) => (
            <label key={value} className="hs-row">
              <input
                type="radio"
                name="invite"
                value={value}
                checked={invite === value}
                onChange={() => setInvite(value)}
              />
              {words}
            </label>
          ))}
        </fieldset>
      )}
      <Button variant="dark" type="submit" disabled={pending}>
        {submitLabel}
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

/** What became of an invitation, in Ben's words. */
function invitationWords(invitation: HandymanInvitationView): string {
  return invitation.sent
    ? `Invitation sent by ${CHANNEL_WORDS[invitation.channel]}. He can accept it until ${dayWords(invitation.expiresAt)}.`
    : `The invitation was not sent: ${notSentWords(invitation.reason)}. Send it again from here.`;
}

export function DeskHandymanNew() {
  const add = usePost('deskAddHandyman', {}, CHANGES);
  const queries = useQueryClient();
  const [, navigate] = useLocation();
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Add a handyman"
        about="Who he is, what he does and where he works from. He sets his own working days once he has signed in."
      />
      <Link href="/desk/handymen">Back to the handymen</Link>
      <HandymanForm
        person={null}
        label="Add a handyman"
        submitLabel="Add him"
        withInvite
        pending={add.isPending}
        onSave={async (details, invite) => {
          const body: AddHandymanRequest = { ...details, invite };
          const saved = await add.mutateAsync(body);
          queries.setQueryData(addedKey(saved.partyId), saved.invitation ?? 'none');
          navigate(`/desk/handymen/${saved.partyId}`);
          return null;
        }}
      />
    </div>
  );
}

function InvitationForm({ person }: { person: DeskHandyman }) {
  const send = usePost('deskInviteHandyman', { partyId: person.partyId }, ['deskHandymen']);
  const queries = useQueryClient();
  const [channel, setChannel] = useState<HandymanInviteChannel>('sms');
  const [said, setSaid] = useState<string | null>(null);
  if (!person.active) return <Muted>Restart his work before you invite him.</Muted>;
  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={`Sign-in invitation for ${person.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (send.isPending) return;
        setSaid(null);
        void send
          .mutateAsync({ channel })
          .then((invitation) => {
            queries.removeQueries({ queryKey: addedKey(person.partyId) });
            setSaid(invitationWords(invitation));
          })
          .catch((error: unknown) =>
            setSaid(
              refusalOf(error) === 'handyman_stopped'
                ? 'His work is stopped. Restart it before you invite him.'
                : 'The invitation was not made. Try again.',
            ),
          );
      }}
    >
      <Muted>
        The link signs him in on his phone and opens his app. It works once, for seven days, and a new one
        replaces any he has not used.
      </Muted>
      <label className="hs-stack">
        Send by
        <select
          className="hs-field"
          value={channel}
          onChange={(event) => setChannel(event.target.value as HandymanInviteChannel)}
        >
          <option value="sms">Text message</option>
          <option value="whatsapp">WhatsApp</option>
        </select>
      </label>
      <Button variant="dark" type="submit" disabled={send.isPending}>
        {person.login.state === 'none' ? 'Send invitation' : 'Send a new invitation'}
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function ActiveForm({ person }: { person: DeskHandyman }) {
  const change = usePost('deskHandymanActive', { partyId: person.partyId }, CHANGES);
  const [confirming, setConfirming] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const save = (active: boolean) => {
    setSaid(null);
    void change
      .mutateAsync({ active })
      .then((result) => {
        setConfirming(false);
        setSaid(
          result.active
            ? 'His work is restarted. Send him a new invitation so he can sign in.'
            : result.liveJobs > 0
              ? `His work is stopped. He still has ${result.liveJobs} live ${result.liveJobs === 1 ? 'job' : 'jobs'}. Give each to another handyman from the jobs queue.`
              : 'His work is stopped.',
        );
      })
      .catch(() => setSaid('That was not changed. Try again.'));
  };

  return (
    <div className="hs-stack">
      {person.active ? (
        confirming ? (
          <div className="hs-stack" role="group" aria-label="Stop his work">
            <p>
              Once his work is stopped he can&apos;t be offered jobs or sign in, and calls and texts to his
              number reach the desk.
            </p>
            <div className="hs-row">
              <Button variant="dark" disabled={change.isPending} onClick={() => save(false)}>
                Yes, stop his work
              </Button>
              <Button variant="ghost" disabled={change.isPending} onClick={() => setConfirming(false)}>
                Keep him working
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            Stop his work
          </Button>
        )
      ) : (
        <Button variant="dark" disabled={change.isPending} onClick={() => save(true)}>
          Restart his work
        </Button>
      )}
      {said && <p role="status">{said}</p>}
    </div>
  );
}

/**
 * Whether he is shown jobs: Ben's approval and the last day his insurance covers, saved together
 * through the one vetting route. Someone who may not change them reads them.
 */
function CanTakeJobs({ person, canChange }: { person: DeskHandyman; canChange: boolean }) {
  const now = useNow();
  const save = usePost('deskHandymanVetting', { partyId: person.partyId }, ['deskHandymen']);
  const standing = jobsStanding(person, now);
  const [approved, setApproved] = useState(standing.approved);
  const [insuredUntil, setInsuredUntil] = useState(person.insuredUntil ?? '');
  const [said, setSaid] = useState<string | null>(null);

  if (person.stage !== 'onboarded')
    return <p className="hs-tiny">He is not shown any jobs: he has no profile yet.</p>;

  const state = (
    <>
      <div className="hs-row">
        {jobsStandingLabels(standing).map((label) => (
          <Chip key={label} tone={standing.shown && standing.insurance === 'current' ? 'g' : 'a'}>
            {label}
          </Chip>
        ))}
      </div>
      <p>{jobsStandingWords(person, standing)}</p>
      {!person.active && <Muted>His work is stopped, so he is shown no jobs whatever is set here.</Muted>}
    </>
  );

  if (!canChange)
    return (
      <div className="hs-stack">
        {state}
        <p className="hs-tiny">Approved: {standing.approved ? 'Yes' : 'No'}</p>
        <p className="hs-tiny">
          Insured until: {person.insuredUntil ? dateWords(person.insuredUntil) : 'No date'}
        </p>
        <Muted>Only someone who manages the handymen can change this.</Muted>
      </div>
    );

  const submit = () => {
    if (insuredUntil && !/^\d{4}-\d{2}-\d{2}$/.test(insuredUntil))
      return setSaid('Give the last day his insurance covers, or leave it empty.');
    setSaid(null);
    void save
      .mutateAsync({ approved, insuredUntil: insuredUntil || null })
      .then(() => setSaid('Saved.'))
      .catch(() => setSaid('That was not saved. Try again.'));
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={`Can ${person.name} take jobs`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending) submit();
      }}
    >
      {state}
      <label className="hs-row">
        <input
          type="checkbox"
          role="switch"
          checked={approved}
          onChange={(event) => setApproved(event.target.checked)}
        />
        Approved
      </label>
      <label className="hs-stack">
        Insured until
        <input
          className="hs-field"
          type="date"
          value={insuredUntil}
          onChange={(event) => setInsuredUntil(event.target.value)}
        />
      </label>
      <Muted>The last day his insurance covers, from his certificate. Empty means none on record.</Muted>
      <Button variant="dark" type="submit" disabled={save.isPending}>
        Save
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function DeskHandymanPage({ partyId, canVet = false }: { partyId: string; canVet?: boolean }) {
  const list = useRoute('deskHandymen');
  const edit = usePost('deskEditHandyman', { partyId }, CHANGES);
  const queries = useQueryClient();
  const [added] = useState(
    () => queries.getQueryData<HandymanInvitationView | 'none'>(addedKey(partyId)) ?? null,
  );

  if (list.isPending) return <Loading label="Loading the handyman" />;
  if (list.isError) return <Failed what="the handyman" onRetry={() => void list.refetch()} />;
  const person = list.data.people.find((each) => each.partyId === partyId);
  if (!person)
    return (
      <div className="hs-stack hs-span">
        <DeskTabs />
        <Empty title="There is no such handyman">
          <Link href="/desk/handymen">Back to the handymen</Link>
        </Empty>
      </div>
    );

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title={person.name} />
      <div className="hs-row">
        {person.active ? <Chip tone="g">Working</Chip> : <Chip tone="a">Stopped</Chip>}
        <Chip tone="s">{loginWords(person.login)}</Chip>
      </div>
      <Link href="/desk/handymen">Back to the handymen</Link>
      {added && (
        <p role="status">
          {person.name} is added.{' '}
          {added === 'none'
            ? 'No invitation has gone yet: send it from here when he is ready.'
            : invitationWords(added)}
        </p>
      )}
      <Section title="Can take jobs">
        <CanTakeJobs key={person.partyId} person={person} canChange={canVet} />
      </Section>
      <Section title="Sign-in">
        <p className="hs-tiny">{loginWords(person.login)}</p>
        <InvitationForm person={person} />
      </Section>
      <Section title="His number for customers">
        {person.maskedNumber ? (
          <p className="hs-tiny">His customers see {phoneWords(person.maskedNumber)} for him.</p>
        ) : person.stage === 'onboarded' && person.active ? (
          <p className="hs-tiny">
            <Chip tone="a">He needs a masked number</Chip> His jobs are not masked until he has one.
          </p>
        ) : null}
        {person.stage === 'onboarded' && (person.active || person.maskedNumber) ? (
          <MaskedNumberForm person={person} spare={list.data.spareMaskedNumbers} />
        ) : null}
      </Section>
      <Section title="Working days">
        <Link href={`/desk/handymen/${person.partyId}/availability`}>Working days and days off</Link>
      </Section>
      <Section title="His details">
        <HandymanForm
          person={person}
          label={`Details for ${person.name}`}
          submitLabel="Save his details"
          withInvite={false}
          pending={edit.isPending}
          onSave={async (details) => {
            await edit.mutateAsync(details);
            return 'His details are saved.';
          }}
        />
      </Section>
      <Section title="His work">
        <ActiveForm person={person} />
      </Section>
      {person.mobile && <Muted>His own mobile: {phoneWords(person.mobile)}. Never given to customers.</Muted>}
    </div>
  );
}
