/**
 * The quote's opening, before the price: the loading stage, then the welcome offer. Ported with
 * their markup and classes from the old app's `QuotePreparingScreen` (the orbit resolving onto the
 * chosen face) and its `DarkHeroOffer` in welcome-gift mode (the face slides up into a header, and
 * the gift rises in beneath it: pick one small job, its price struck through and FREE).
 *
 * Adapted to what is true when the link opens. The handyman accepted the job and checked his
 * quote before the link was sent, so the stage never pretends to look for someone: it opens the
 * quote and lands on him, in his skin (his photo where the business has set one, else his initial).
 * The orbit carries no roster of other faces, no rating or job count is invented, and the trust
 * strip is only what the business has set. The stage waits for the quote itself, never declares
 * progress on a timer, and is skipped on a return visit.
 *
 * The gift and its pool are the API's (`welcomeGift`); the page only records the pick, and the
 * checkout checks it again.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { ArrowRight, Check, ShieldCheck, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CategoryIcon } from './CategoryIcon';
import { pounds } from './format';
import { skinOf } from './Sections';
import './tailwind.css';

type Gift = NonNullable<QuotePageView['welcomeGift']>;

/** The stage's beats: opening the quote, then the assigned handyman held centre. */
export const INTRO_PACE = { openingMs: 3_200, resolveMs: 1_500 };
/** At most this many gift tiles before "See more": a fifth pushes the button below a phone's fold. */
const TILE_CAP = 4;
/** The orbit's radius and its five empty seats, as the old stage drew them. */
const RADIUS = 104;
const SEATS = [0, 1, 2, 3, 4];
const GREEN = '#7DB00E';
const HAND_UNDERLINE =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='12' viewBox='0 0 120 12'><path d='M2 8 C 30 2, 70 2, 118 7' stroke='%237DB00E' stroke-width='5' fill='none' stroke-linecap='round'/></svg>\")";

const STYLES = `
  @keyframes hs-prep-rise { 0% { transform: translateY(14px); opacity: 0; } 100% { transform: translateY(0); opacity: 1; } }
  .hs-prep-rise { animation: hs-prep-rise .55s cubic-bezier(.23,1,.32,1) both; }
  .hs-prep-d1 { animation-delay: .08s; }
  .hs-prep-d2 { animation-delay: .16s; }
  .hs-ah-d3 { animation-delay: .18s; }
  .hs-ah-d4 { animation-delay: .24s; }
  @keyframes hs-pop { 0% { transform: scale(0.6); opacity: 0; } 60% { transform: scale(1.08); } 100% { transform: scale(1); opacity: 1; } }
  @keyframes hs-orbit-spin { to { transform: rotate(360deg); } }
  @keyframes hs-orbit-unspin { to { transform: rotate(-360deg); } }
  .hs-orbit-spin { animation: hs-orbit-spin 16s linear infinite; }
  .hs-ah-underline { background-image: ${HAND_UNDERLINE}; background-repeat: no-repeat; background-position: bottom left; background-size: 100% 10px; padding-bottom: 6px; white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) { .hs-prep-rise, .hs-orbit-spin { animation: none; } }
`;

export interface QuoteIntroProps {
  /** The quote, once it has loaded. Null while it is being fetched. */
  view: QuotePageView | null;
  /** The stage is done: the quote is next. `gift` is the pick, or null for none. */
  onDone: (gift: string | null) => void;
  pace?: typeof INTRO_PACE;
}

export function QuoteIntro({ view, onDone, pace = INTRO_PACE }: QuoteIntroProps) {
  const reduceMotion = prefersReducedMotion();
  const [opened, setOpened] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [offerShown, setOfferShown] = useState(false);
  const done = useRef(false);
  const finish = (gift: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(gift);
  };

  // The opening beat runs its length once; the quote arriving is what lets it resolve.
  useEffect(() => {
    const t = setTimeout(() => setOpened(true), reduceMotion ? 0 : pace.openingMs);
    return () => clearTimeout(t);
  }, [pace.openingMs, reduceMotion]);
  useEffect(() => {
    if (opened && view) setResolved(true);
  }, [opened, view]);

  const gift = view?.welcomeGift;
  useEffect(() => {
    if (!resolved) return;
    const t = setTimeout(
      () => (gift ? setOfferShown(true) : finish(null)),
      reduceMotion ? 0 : pace.resolveMs,
    );
    return () => clearTimeout(t);
  }, [resolved, gift, pace.resolveMs, reduceMotion]);

  const first = view?.customerFirstName ?? '';
  const skin = view ? skinOf(view) : null;
  const gotIt = skin
    ? `${skin.name}’s got your job${first ? `, ${first}` : ''}`
    : `Your quote is ready${first ? `, ${first}` : ''}`;
  const business = view?.business.name ?? 'Handy';
  const face = skin ?? { name: business, photoUrl: null };

  if (offerShown && gift)
    return (
      <div className="cq-tw">
        <div className="min-h-screen bg-[#1D2D3D] text-white flex flex-col items-center justify-center px-6 py-2 font-sans antialiased">
          <style>{STYLES}</style>
          <Wordmark name={business} className="mb-2" />
          <div className="w-full max-w-md">
            <div className="flex flex-col items-center text-center mb-2.5">
              <div className="relative flex items-start justify-center" style={{ height: 78 }}>
                <div className="relative origin-top" style={{ transform: 'scale(0.61)' }}>
                  <Avatar face={face} className="w-32 h-32 border-4 shadow-2xl text-5xl" />
                  <span
                    className="absolute top-0 right-0 w-8 h-8 rounded-full bg-[#7DB00E] flex items-center justify-center ring-4 ring-[#1D2D3D]"
                    aria-hidden="true"
                  >
                    <Check className="w-[18px] h-[18px] text-white" strokeWidth={3.5} />
                  </span>
                </div>
              </div>
              <div className="mt-2 leading-tight">
                <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#a3d65f]">
                  {skin ? 'Your handyman' : 'Your quote'}
                </div>
                <div className="mt-1 text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                  {gotIt}
                </div>
              </div>
            </div>
            <WelcomeGift gift={gift} handymanName={skin?.name ?? null} onDone={finish} />
          </div>
        </div>
      </div>
    );

  return (
    <div className="cq-tw">
      <div className="min-h-screen bg-[#1D2D3D] font-sans text-white flex flex-col" aria-busy={!resolved}>
        <style>{STYLES}</style>
        <Wordmark name={business} className="pt-7 hs-prep-rise" />
        <div className="flex-1 flex flex-col items-center px-4 text-center w-full">
          <div className="shrink-0" style={{ height: '9vh' }} />
          <div
            className="relative shrink-0 hs-prep-rise hs-prep-d1 overflow-hidden"
            style={{ width: 264, height: 264 }}
            role="img"
            aria-label={resolved ? gotIt : 'Opening your quote'}
          >
            <div
              className={`absolute rounded-full border border-dashed border-white/15 transition-opacity duration-500 ${resolved ? 'opacity-0' : 'opacity-100'}`}
              style={{ inset: 28 }}
              aria-hidden="true"
            />
            <div
              className={`absolute inset-0 transition-opacity duration-500 ${resolved ? 'opacity-0' : 'opacity-100'} ${reduceMotion ? '' : 'hs-orbit-spin'}`}
              aria-hidden="true"
            >
              {SEATS.map((i) => {
                const angle = Math.round((360 / SEATS.length) * i) - 90;
                return (
                  <div
                    key={i}
                    className="absolute left-1/2 top-1/2 w-11 h-11 -ml-[22px] -mt-[22px]"
                    style={{ transform: `rotate(${angle}deg) translateX(${RADIUS}px)` }}
                  >
                    <div className="w-11 h-11 rounded-full border-2 border-white/40 bg-white/10 shadow-md" />
                  </div>
                );
              })}
            </div>
            {resolved && (
              <div
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-20"
                aria-hidden="true"
              >
                <div className="relative" style={{ animation: 'hs-pop .5s cubic-bezier(.23,1,.32,1) both' }}>
                  <Avatar face={face} className="w-32 h-32 border-4 shadow-2xl text-5xl" />
                  <span
                    className="absolute top-0 right-0 w-8 h-8 rounded-full bg-[#7DB00E] flex items-center justify-center ring-4 ring-[#1D2D3D]"
                    style={{ animation: 'hs-pop .45s ease-out .3s both' }}
                  >
                    <Check className="w-[18px] h-[18px] text-white" strokeWidth={3.5} />
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className="max-w-md mt-6">
            {resolved ? (
              <div style={{ animation: 'hs-prep-rise .5s cubic-bezier(.23,1,.32,1) both' }}>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#a3d65f]">
                  {skin ? 'Your handyman' : 'Your quote'}
                </p>
                <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold tracking-tight">{gotIt}</h1>
              </div>
            ) : (
              <div>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight hs-prep-rise hs-prep-d1">
                  {first ? `One moment, ${first}.` : 'One moment.'}
                </h1>
                <p className="text-slate-300 mt-2 text-sm hs-prep-rise hs-prep-d2">
                  Opening your checked quote…
                </p>
              </div>
            )}
          </div>
        </div>
        <TrustStrip trust={view?.trust} />
      </div>
    </div>
  );
}

/** The old wordmark: the brand's first word in white, the rest in green. */
function Wordmark({ name, className = '' }: { name: string; className?: string }) {
  const [lead, ...rest] = name.trim().split(/\s+/);
  return (
    <div className={`flex items-center justify-center gap-2 ${className}`}>
      <span className="text-base font-extrabold tracking-tight text-white">
        {lead}
        {rest.length > 0 && <span className="text-[#7DB00E]">{rest.join('')}</span>}
      </span>
    </div>
  );
}

function Avatar({ face, className }: { face: { name: string; photoUrl: string | null }; className: string }) {
  return (
    <div className={`rounded-full overflow-hidden border-[#7DB00E] bg-white/10 ${className}`}>
      {face.photoUrl ? (
        <img src={face.photoUrl} alt={face.name} className="w-full h-full object-cover" decoding="async" />
      ) : (
        <span className="w-full h-full flex items-center justify-center font-extrabold text-white">
          {face.name.charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

/** The old trust strip under the stage, with only what the business has set. */
function TrustStrip({ trust }: { trust: QuotePageView['trust'] | undefined }) {
  if (!trust?.rating && !trust?.insured && !trust?.identity) return null;
  return (
    <div className="pb-8 px-4 text-center hs-prep-rise hs-prep-d2">
      {trust.rating && (
        <div className="flex items-center justify-center gap-2 text-sm">
          <Star className="w-4 h-4 fill-[#7DB00E] text-[#7DB00E]" aria-hidden="true" />
          <span className="text-slate-300">{trust.rating}</span>
        </div>
      )}
      {(trust.insured || trust.identity) && (
        <div className="mt-2.5 flex items-center justify-center gap-x-3 gap-y-1 flex-wrap text-xs text-slate-400 font-medium">
          {trust.insured && (
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[#7DB00E]" aria-hidden="true" /> {trust.insured}
            </span>
          )}
          {trust.insured && trust.identity && <span className="text-slate-600">·</span>}
          {trust.identity && (
            <span className="inline-flex items-center gap-1">
              <Check className="w-3.5 h-3.5 text-[#7DB00E]" strokeWidth={3} aria-hidden="true" />{' '}
              {trust.identity}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** The welcome offer: one small job, picked from the pool, done free on the same visit. */
function WelcomeGift({
  gift,
  handymanName,
  onDone,
}: {
  gift: Gift;
  handymanName: string | null;
  onDone: (gift: string | null) => void;
}) {
  // The first tile is picked to start with, so the button always claims something; tapping the
  // picked tile clears it, and the link under the button is the way to say no.
  const [picked, setPicked] = useState<string | null>(gift.options[0]?.id ?? null);
  const [all, setAll] = useState(false);
  const shown = all ? gift.options : gift.options.slice(0, TILE_CAP);
  const hidden = gift.options.length - shown.length;
  return (
    <section aria-labelledby="gift-heading" className="text-center">
      <h1
        id="gift-heading"
        className="text-[1.35rem] sm:text-[1.7rem] leading-[1.12] font-extrabold tracking-tight text-white hs-prep-rise hs-prep-d1"
      >
        {handymanName ? `While ${handymanName}’s there` : 'While we’re there'}, pick one small job —{' '}
        <span className="hs-ah-underline text-[#a3d65f]">on us</span>
      </h1>
      <p className="mt-1.5 text-[13px] leading-snug text-slate-300 hs-prep-rise hs-prep-d2">
        {gift.offerName ? `${gift.offerName}: your gift` : 'Your welcome gift'}, done on the same visit.
        Choose one:
      </p>
      <div className="mt-3 bg-white rounded-2xl border border-slate-200 shadow-lg p-2 hs-prep-rise hs-ah-d3">
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby="gift-heading">
          {shown.map((option) => {
            const on = picked === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setPicked(on ? null : option.id)}
                className={`relative flex min-h-[100px] flex-col rounded-2xl border-2 px-2.5 pt-2.5 pb-2 text-left transition-all duration-150 active:scale-[0.97] ${
                  on
                    ? 'bg-[#f6fbec] -translate-y-0.5'
                    : 'bg-white border-slate-200 hover:border-slate-300 hover:shadow-sm'
                }`}
                style={
                  on
                    ? {
                        borderColor: GREEN,
                        boxShadow: `0 0 0 1px ${GREEN}, 0 10px 22px -10px rgba(125,176,14,0.55)`,
                      }
                    : undefined
                }
              >
                <span className="flex items-start justify-between gap-2">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${on ? 'text-white' : 'text-[#5a8209]'}`}
                    style={{ backgroundColor: on ? GREEN : 'rgba(125,176,14,0.14)' }}
                    aria-hidden="true"
                  >
                    <CategoryIcon
                      category={option.category}
                      className="h-[18px] w-[18px]"
                      strokeWidth={2.25}
                    />
                  </span>
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${on ? '' : 'border-slate-300 bg-white'}`}
                    style={on ? { backgroundColor: GREEN, borderColor: GREEN } : undefined}
                    aria-hidden="true"
                  >
                    {on && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3.5} />}
                  </span>
                </span>
                <span className="mt-1.5 block text-[14px] font-bold leading-[1.22] text-slate-900">
                  {option.label}
                </span>
                <span className="mt-auto flex items-center gap-1.5 pt-1">
                  <s className="text-[13px] font-semibold tabular-nums text-slate-400">
                    {pounds(option.listPricePence)}
                  </s>
                  <span className="inline-flex items-center rounded-full bg-[#7DB00E] px-2.5 py-[2px] text-[11px] font-extrabold tracking-wide text-white">
                    FREE
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="mt-2 w-full text-center text-[13px] font-bold text-[#5a8209] hover:text-[#4a6e07] underline underline-offset-4 decoration-[#7DB00E]/40 transition-colors"
          >
            See {hidden} more option{hidden === 1 ? '' : 's'}
          </button>
        )}
      </div>
      <div className="mt-3 space-y-1.5 hs-prep-rise hs-ah-d4">
        <button
          type="button"
          onClick={() => onDone(picked)}
          className="w-full inline-flex items-center justify-center gap-2 rounded-full px-6 py-3 text-base font-extrabold text-white shadow-lg bg-[#7DB00E] hover:bg-[#6da000] transition-all active:scale-[0.98] whitespace-nowrap"
        >
          {picked ? 'Claim my free task' : 'Continue to my price'}
          <ArrowRight className="w-5 h-5" strokeWidth={2.6} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onDone(null)}
          className="w-full text-center text-sm font-semibold py-1 underline underline-offset-4 text-slate-300 decoration-white/25"
        >
          No thanks, just my quote
        </button>
      </div>
      <p className="mt-3 text-center text-[11px] leading-relaxed text-slate-400 hs-prep-rise hs-ah-d4">
        One free task per new customer, done alongside your booked job. You’ll see it on your quote as a £0
        line.
      </p>
    </section>
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
}
