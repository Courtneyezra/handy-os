/**
 * A new landlord's first minutes on their link: a few slides that add a home and who lives in it. The
 * home is saved on the tenants slide, because the form's API takes a home with its tenants; a tenant can
 * be left for later. Each slide slides in from the side it is reached from, and a landlord who prefers
 * less motion gets plain cuts (`onboarding.css`).
 */
import type { AddHomeRequest, LandlordFormView } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useId, useState } from 'react';
import { PersonFields } from './HomeForms';
import './onboarding.css';

type Slide = 'welcome' | 'home' | 'tenants' | 'done';
const ORDER: readonly Slide[] = ['welcome', 'home', 'tenants', 'done'];
const emptyRow = { name: '', mobile: '' };

/** The house the slides share: its roof drops, its window lights and its door opens as a slide arrives. */
function House({ people }: { people: number }) {
  return (
    <svg className="hs-ob-house" viewBox="0 0 120 100" role="img" aria-label="A home">
      <rect className="hs-ob-wall" x="20" y="45" width="80" height="45" rx="3" />
      <path className="hs-ob-roof" d="M12 48 L60 14 L108 48 Z" />
      <rect className="hs-ob-window" x="30" y="58" width="18" height="16" rx="2" />
      <rect className="hs-ob-window hs-ob-window-b" x="72" y="58" width="18" height="16" rx="2" />
      <rect className="hs-ob-door" x="53" y="62" width="14" height="28" rx="2" />
      {Array.from({ length: Math.min(people, 4) }, (_, n) => (
        <circle
          key={n}
          className="hs-ob-person"
          cx={44 + n * 11}
          cy="96"
          r="4"
          style={{ animationDelay: `${n * 120}ms` }}
        />
      ))}
    </svg>
  );
}

export function Onboarding({
  view,
  save,
  onFinish,
}: {
  view: Pick<LandlordFormView, 'name' | 'business' | 'kind'>;
  /** Saves the home and answers the words to show when it was not saved. */
  save: (home: AddHomeRequest) => Promise<{ saved: true } | { saved: false; said: string }>;
  onFinish: () => void;
}) {
  const manager = view.kind === 'manager';
  const [slide, setSlide] = useState<Slide>('welcome');
  const [from, setFrom] = useState<'forward' | 'back'>('forward');
  const [address, setAddress] = useState('');
  const [owner, setOwner] = useState('');
  const [tenants, setTenants] = useState<readonly { name: string; mobile: string }[]>([emptyRow]);
  const [saved, setSaved] = useState<{ address: string; tenants: string[] }[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const heading = useId();

  const go = (to: Slide) => {
    setFrom(ORDER.indexOf(to) > ORDER.indexOf(slide) ? 'forward' : 'back');
    setSaid(null);
    setSlide(to);
  };
  const named = tenants.filter((row) => row.name.trim() || row.mobile.trim());

  const toTenants = () => {
    if (!address.trim())
      return setSaid('Give the full address with its postcode, like 14 Test Road, Nottingham, NG1 1AA.');
    go('tenants');
  };

  const finishHome = async () => {
    if (named.some((row) => !row.name.trim() || !row.mobile.trim()))
      return setSaid("Give each tenant's name and phone number, or leave both empty.");
    setPending(true);
    const outcome = await save({
      address: address.trim(),
      ownerName: (manager && owner.trim()) || null,
      tenants: named.map((row) => ({ name: row.name.trim(), mobile: row.mobile.trim() })),
    });
    setPending(false);
    if (!outcome.saved) return setSaid(outcome.said);
    setSaved((held) => [...held, { address: address.trim(), tenants: named.map((row) => row.name.trim()) }]);
    setAddress('');
    setOwner('');
    setTenants([emptyRow]);
    go('done');
  };

  const step = ORDER.indexOf(slide);
  return (
    <section className="hs-ob hs-stack" aria-labelledby={heading}>
      <ol className="hs-ob-dots" aria-label={`Step ${step + 1} of ${ORDER.length}`}>
        {ORDER.map((name, n) => (
          <li key={name} className={n <= step ? 'hs-ob-dot hs-ob-dot-on' : 'hs-ob-dot'} aria-hidden="true" />
        ))}
      </ol>
      {/* The key replays the slide's entrance each time it changes. */}
      <div key={slide} className={`hs-ob-slide hs-stack hs-ob-from-${from}`}>
        <House
          people={
            slide === 'tenants' ? named.length : slide === 'done' ? (saved.at(-1)?.tenants.length ?? 0) : 0
          }
        />
        {slide === 'welcome' && (
          <>
            <h1 id={heading}>Hello {view.name}</h1>
            <p>
              Let&apos;s add {manager ? 'the first home you look after' : 'your first home'} and who lives
              there. It takes about a minute. {view.business} then welcomes each tenant for you.
            </p>
            <Button variant="hy" onClick={() => go('home')}>
              Start
            </Button>
          </>
        )}
        {slide === 'home' && (
          <form
            className="hs-stack"
            noValidate
            aria-label="Add a home"
            onSubmit={(event) => {
              event.preventDefault();
              toTenants();
            }}
          >
            <h2 id={heading}>Which home is it?</h2>
            <label className="hs-stack">
              Address
              <input
                className="hs-field"
                autoComplete="off"
                maxLength={300}
                placeholder="14 Test Road, Nottingham, NG1 1AA"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </label>
            {manager && (
              <label className="hs-stack">
                Owner&apos;s name
                <input
                  className="hs-field"
                  autoComplete="off"
                  maxLength={120}
                  value={owner}
                  onChange={(event) => setOwner(event.target.value)}
                />
              </label>
            )}
            {said && <p role="alert">{said}</p>}
            <Button variant="hy" type="submit">
              Next
            </Button>
            <Button variant="line" type="button" onClick={() => go(saved.length ? 'done' : 'welcome')}>
              Back
            </Button>
          </form>
        )}
        {slide === 'tenants' && (
          <form
            className="hs-stack"
            noValidate
            aria-label="Add the tenants"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void finishHome();
            }}
          >
            <h2 id={heading}>Who lives there?</h2>
            <p className="hs-tiny hs-mut">{address}</p>
            {tenants.map((row, index) => (
              <PersonFields
                key={index}
                nameLabel={index ? `Tenant ${index + 1}'s name` : "Tenant's name"}
                phoneLabel={index ? `Tenant ${index + 1}'s phone` : "Tenant's phone"}
                row={row}
                onChange={(next) => setTenants((held) => held.map((h, i) => (i === index ? next : h)))}
              />
            ))}
            {tenants.length < 8 && (
              <Button variant="line" type="button" onClick={() => setTenants((held) => [...held, emptyRow])}>
                Another tenant here
              </Button>
            )}
            <p className="hs-tiny hs-mut">No tenant yet? Leave this empty and add them later.</p>
            {said && <p role="alert">{said}</p>}
            <Button variant="hy" type="submit" busy={pending}>
              Save this home
            </Button>
            <Button variant="line" type="button" disabled={pending} onClick={() => go('home')}>
              Back
            </Button>
          </form>
        )}
        {slide === 'done' && (
          <>
            <h2 id={heading}>{saved.length === 1 ? 'Home saved' : `${saved.length} homes saved`}</h2>
            <ul aria-label="Homes you have added" className="hs-stack">
              {saved.map((home, n) => (
                <li key={n}>
                  <b>{home.address}</b>
                  <span className="hs-tiny hs-mut">
                    {' '}
                    {home.tenants.length ? home.tenants.join(', ') : 'No tenant yet'}
                  </span>
                </li>
              ))}
            </ul>
            <Button variant="hy" onClick={() => go('home')}>
              Add another home
            </Button>
            <Button variant="navy" onClick={onFinish}>
              I&apos;m done
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
