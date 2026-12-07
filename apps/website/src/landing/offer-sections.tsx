/** The landlord offer page's own sections, drawn in the landing pages' styles beside the parts they share. */
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import {
  ArrowDown,
  BadgeCheck,
  Building2,
  CalendarCheck,
  Check,
  CheckCircle,
  ChevronDown,
  ClipboardList,
  Droplets,
  Gift,
  Home,
  Info,
  KeyRound,
  MessageCircle,
  Paintbrush,
  Phone,
  RotateCcw,
  Scale,
  Shield,
  SlidersHorizontal,
  Wrench,
  Zap,
} from 'lucide-react';
import { ComparisonCell, ComparisonLabels } from './comparison';
import type { Offer, ThreadMessage } from './config';
import { useCtaClick, useLanding } from './context';
import { StepCards } from './home-sections';
import ben from './images/ben-estimator.webp';
import doneJob from './images/job-sink.webp';
import reportedTap from './images/pain-mould.webp';
import { BUTTON, HERO_BUTTON, HandLogo } from './parts';
import { ROSTER } from './roster';
import { STICKY_BUTTON, StickyShell } from './sticky-bar';
import { TeamCarousel } from './team-carousel';

const JOIN = 'join';
const HEADING = 'text-3xl md:text-4xl lg:text-5xl font-bold';

export function useOffer(): Offer {
  const { offer } = useLanding();
  if (!offer) throw new Error('useOffer is used outside the landlord offer page');
  return offer;
}

/**
 * The founding offer in one line: the offer's own words until the count of homes left is read, then
 * the sentences the join form writes from the same read.
 */
export function useFoundingLine({ content, countPath }: Offer): string {
  const [line, setLine] = useState(content.founding.line);
  useEffect(() => {
    let left = false;
    fetch(countPath, { headers: { accept: 'application/json' } })
      .then((reply) =>
        reply.ok ? (reply.json() as Promise<{ foundingLeft: number; foundingTotal: number }>) : null,
      )
      .then((count) => {
        if (!count || left || count.foundingLeft === count.foundingTotal) return;
        setLine(
          count.foundingLeft > 0
            ? `${count.foundingLeft} of the first ${count.foundingTotal} homes still get their first month free.`
            : `The first ${count.foundingTotal} homes have all joined, so the free first month is over.`,
        );
      })
      .catch(() => {
        // The line already says what the offer is.
      });
    return () => {
      left = true;
    };
  }, [countPath]);
  return line;
}

function toJoin(event: MouseEvent): void {
  const form = document.getElementById(JOIN);
  if (!form) return;
  event.preventDefault();
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  form.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
}

/** A link down to the join form, which is the page's one way to join beside a call. */
export function JoinLink({
  source,
  className,
  children,
}: {
  source: string;
  className: string;
  children: ReactNode;
}) {
  const clicked = useCtaClick();
  return (
    <a
      href={`#${JOIN}`}
      onClick={(event) => {
        clicked(source);
        toJoin(event);
      }}
      className={className}
    >
      {children}
    </a>
  );
}

const TRUST_ICONS = [Shield, BadgeCheck, CalendarCheck, RotateCcw];

export function OfferHero({ founding }: { founding: string }) {
  const { phoneE164, phoneDisplay } = useLanding();
  const { content, appOrigin } = useOffer();
  const clicked = useCtaClick();
  return (
    <section id="hero" className="relative px-4 lg:px-8 pt-10 pb-14 lg:pt-16 lg:pb-24 font-medium">
      <div className="max-w-4xl mx-auto text-center">
        <div className="inline-flex items-center gap-2.5 rounded-full mb-7 pl-1.5 pr-4 py-1.5 bg-white/10 backdrop-blur-md border border-white/15 shadow-lg shadow-black/20">
          <span className="flex items-center justify-center w-7 h-7 rounded-full bg-amber-400 text-slate-900 shrink-0">
            <Home className="w-4 h-4" strokeWidth={2.5} />
          </span>
          <span className="text-white font-semibold text-xs md:text-sm uppercase tracking-[0.16em]">
            {content.eyebrow}
          </span>
        </div>

        <p className="flex items-center justify-center gap-3 md:gap-5 mb-6">
          <span className="text-[6.5rem] md:text-[9rem] lg:text-[11rem] font-extrabold leading-[0.8] tracking-tight text-amber-400 drop-shadow-xl">
            {content.price.figure}
          </span>
          <span className="text-left">
            <span className="block text-xl md:text-3xl lg:text-4xl font-bold text-white leading-tight max-w-[9ch]">
              {content.price.per}
            </span>
            <span className="block mt-1.5 text-xs md:text-sm font-semibold uppercase tracking-[0.14em] text-slate-300">
              {content.price.note}
            </span>
          </span>
        </p>

        <h1 className="text-3xl md:text-5xl lg:text-6xl font-bold text-white leading-[1.08] mb-5 drop-shadow-xl [text-wrap:balance]">
          {content.h1.split(/(?<=\.) /).map((sentence, i) => (
            <span key={sentence} className={i === 0 ? 'block' : 'block text-amber-400'}>
              {sentence}
            </span>
          ))}
        </h1>
        <p className="text-lg md:text-xl text-slate-200 max-w-2xl mx-auto mb-8 drop-shadow-md [text-wrap:balance]">
          {content.lede}
        </p>

        <p
          role="status"
          className="inline-flex items-center gap-3 text-left rounded-2xl md:rounded-full mb-8 pl-2 pr-5 py-2 bg-amber-400 text-slate-900 font-bold text-sm md:text-base shadow-lg shadow-amber-400/25"
        >
          <span className="flex items-center justify-center w-9 h-9 rounded-full bg-slate-900 text-amber-400 shrink-0">
            <Gift className="w-5 h-5" />
          </span>
          {founding}
        </p>

        <div className="flex flex-col sm:flex-row gap-4 justify-center max-w-xl mx-auto mb-5 text-lg md:text-xl">
          <JoinLink
            source="hero_join"
            className={`${HERO_BUTTON} flex-1 !h-auto py-4 !text-lg md:!text-xl bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full shadow-lg shadow-amber-400/20`}
          >
            {content.cta.join}
            <ArrowDown />
          </JoinLink>
          <a
            href={`tel:${phoneE164}`}
            onClick={() => clicked('hero_call')}
            className={`${HERO_BUTTON} flex-1 !h-auto py-4 !text-lg md:!text-xl border-2 border-white/40 hover:bg-white/10 text-white font-bold rounded-full`}
          >
            <Phone />
            {phoneDisplay}
          </a>
        </div>
        <p className="mb-10">
          <a href={appOrigin} className="text-sm text-white/70 underline hover:text-white transition-colors">
            {content.cta.signIn}
          </a>
        </p>

        <ul className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-white/80 text-sm md:text-base">
          {content.trust.map((line, i) => {
            const Icon = TRUST_ICONS[i % TRUST_ICONS.length]!;
            return (
              <li key={line} className="flex items-center gap-2">
                <Icon className="w-5 h-5 text-amber-400 shrink-0" />
                <span>{line}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** The usual way's many steps beside the plan's few, each column filling the same height. */
export function OfferComparison() {
  const { compare } = useOffer().content;
  return (
    <section id="compare" className="bg-white px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-4xl mx-auto">
        <div className="text-center mb-10 lg:mb-14">
          <h2 className={`${HEADING} text-slate-900 mb-4`}>{compare.heading}</h2>
          <p className="text-slate-500 text-lg">{compare.lead}</p>
        </div>

        <ComparisonLabels without={compare.usual.title} withUs={compare.plan.title} />
        <div className="grid grid-cols-2 gap-2 md:gap-4 items-stretch">
          <div className="flex flex-col gap-2 md:gap-3">
            {compare.usual.points.map((point) => (
              <ComparisonCell key={point} className="flex-1">
                {point}
              </ComparisonCell>
            ))}
          </div>
          <div className="flex flex-col gap-2 md:gap-3">
            {compare.plan.points.map((point) => (
              <ComparisonCell key={point} good className="flex-1">
                {point}
              </ComparisonCell>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const BUBBLE: Record<ThreadMessage['from'], { row: string; bubble: string; who: string }> = {
  tenant: {
    row: 'items-start',
    bubble: 'bg-slate-700 text-white rounded-2xl rounded-tl-md',
    who: 'text-slate-400',
  },
  handy: {
    row: 'items-start',
    bubble: 'bg-white text-slate-900 rounded-2xl rounded-tl-md',
    who: 'text-amber-400',
  },
  landlord: {
    row: 'items-end',
    bubble: 'bg-amber-400 text-slate-900 font-bold rounded-2xl rounded-tr-md',
    who: 'text-slate-400',
  },
};

function RepairThread() {
  const { thread } = useOffer().content.demo;
  const { brandName } = useLanding();
  return (
    <div className="w-full max-w-md mx-auto bg-slate-900/90 border border-white/10 rounded-3xl shadow-2xl overflow-hidden text-left">
      <div className="flex items-center gap-3 px-5 py-4 border-b border-white/10 bg-slate-800/60">
        <HandLogo className="w-9 h-9 shrink-0" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-white font-bold text-sm truncate">{brandName}</p>
          <p className="text-slate-400 text-xs">{thread.label}</p>
        </div>
        <div className="flex -space-x-2 shrink-0" aria-hidden="true">
          {ROSTER.slice(0, 3).map((person) => (
            <img
              key={person.name}
              src={person.avatar}
              alt=""
              className="w-8 h-8 rounded-full object-cover border-2 border-slate-900"
            />
          ))}
        </div>
      </div>
      <ol className="p-4 sm:p-5 space-y-4">
        {thread.messages.map((message) => {
          const look = BUBBLE[message.from];
          return (
            <li key={message.who + message.text} className={`flex flex-col ${look.row}`}>
              <span className={`text-[11px] font-bold uppercase tracking-wider mb-1.5 ${look.who}`}>
                {message.who}
              </span>
              <div className={`max-w-[88%] overflow-hidden shadow-lg ${look.bubble}`}>
                {message.photo && (
                  <img
                    src={message.from === 'tenant' ? reportedTap : doneJob}
                    alt={message.photo}
                    className="w-full h-32 object-cover"
                  />
                )}
                <p className="px-4 py-2.5 text-sm leading-snug flex items-center gap-1.5">
                  {message.from === 'landlord' && <Check className="w-4 h-4 shrink-0" strokeWidth={3} />}
                  {message.text}
                </p>
                {message.price && (
                  <div className="mx-3 mb-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex items-center gap-2.5 mb-3">
                      <span className="w-9 h-9 rounded-lg bg-amber-400 flex items-center justify-center shrink-0">
                        <Wrench className="w-4 h-4 text-slate-900" />
                      </span>
                      <div className="leading-tight min-w-0">
                        <p className="text-sm font-bold text-slate-900">{message.price.job}</p>
                        <p className="text-xs text-slate-500">{message.price.label}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-[2fr_1fr] gap-2 text-center text-sm font-bold">
                      <span className="rounded-lg bg-slate-900 text-white py-2">{message.price.yes}</span>
                      <span className="rounded-lg border border-slate-300 text-slate-500 py-2">
                        {message.price.no}
                      </span>
                    </div>
                  </div>
                )}
                {message.kept && (
                  <p className="mx-3 mb-3 flex items-start gap-2 rounded-xl bg-emerald-50 text-emerald-800 px-3 py-2 text-xs font-semibold leading-snug">
                    <CheckCircle className="w-4 h-4 shrink-0" />
                    {message.kept}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="px-5 pb-5 text-xs text-slate-400 leading-relaxed">{thread.note}</p>
    </div>
  );
}

export function OfferDemo() {
  const { demo } = useOffer().content;
  return (
    <section id="demo" className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-10 lg:mb-14">
          <h2 className={`${HEADING} text-white mb-4`}>{demo.heading}</h2>
          <p className="text-white/70 text-lg">{demo.lead}</p>
        </div>
        <div className="grid lg:grid-cols-2 gap-10 lg:gap-16 items-center">
          <ol className="space-y-6 order-2 lg:order-1">
            {demo.steps.map((step, n) => (
              <li key={step.title} className="flex items-start gap-4">
                <span className="flex items-center justify-center w-10 h-10 rounded-full bg-amber-400 text-slate-900 font-extrabold shrink-0">
                  {n + 1}
                </span>
                <span className="text-white">
                  <span className="block font-bold text-xl">{step.title}</span>
                  <span className="block text-white/70 mt-1">{step.text}</span>
                </span>
              </li>
            ))}
          </ol>
          <div className="order-1 lg:order-2">
            <RepairThread />
          </div>
        </div>
      </div>
    </section>
  );
}

const GET_ICONS = [MessageCircle, CalendarCheck, ClipboardList, SlidersHorizontal];

export function OfferGets() {
  const { gets } = useOffer().content;
  return (
    <section id="plan" className="bg-slate-50 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-10 lg:mb-14">
          <h2 className={`${HEADING} text-slate-900 mb-4`}>{gets.heading}</h2>
          <p className="text-slate-500 text-lg">{gets.lead}</p>
        </div>
        <div className="grid md:grid-cols-2 gap-4 lg:gap-6">
          {gets.items.map((item, i) => {
            const Icon = GET_ICONS[i % GET_ICONS.length]!;
            return (
              <div
                key={item.title}
                className="flex gap-4 lg:gap-5 bg-white rounded-3xl p-6 lg:p-8 border border-slate-200 shadow-sm"
              >
                <span className="flex items-center justify-center w-12 h-12 lg:w-14 lg:h-14 rounded-2xl bg-amber-400 text-slate-900 shrink-0">
                  <Icon className="w-6 h-6 lg:w-7 lg:h-7" />
                </span>
                <div>
                  <h3 className="text-lg lg:text-xl font-bold text-slate-900 mb-1.5">{item.title}</h3>
                  <p className="text-slate-600">{item.text}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function OfferFacts() {
  const { facts } = useOffer().content;
  return (
    <section className="bg-slate-900 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-5xl mx-auto">
        <h2 className={`${HEADING} text-white text-center mb-10 lg:mb-14 [text-wrap:balance]`}>
          {facts.heading}
        </h2>
        <div className="grid md:grid-cols-2 gap-4 lg:gap-6">
          {facts.tiles.map((tile) => (
            <div key={tile.figure} className="bg-slate-800 border border-slate-700 rounded-3xl p-6 lg:p-10">
              <p
                className="text-7xl lg:text-8xl font-extrabold text-amber-400 leading-none mb-4"
                aria-hidden="true"
              >
                {tile.figure}
              </p>
              <p className="text-slate-300 lg:text-lg">{tile.text}</p>
            </div>
          ))}
          <div className="md:col-span-2 flex items-start md:items-center gap-4 bg-amber-400 text-slate-900 rounded-3xl p-6 lg:px-10 lg:py-7">
            <span className="flex items-center justify-center w-12 h-12 rounded-2xl bg-slate-900 text-amber-400 shrink-0">
              <Scale className="w-6 h-6" />
            </span>
            <p className="font-semibold lg:text-lg">{facts.news}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function OfferSteps() {
  const { steps, cta } = useOffer().content;
  return (
    <section id="how" className="bg-slate-700 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-7xl mx-auto">
        <h2 className={`${HEADING} text-white text-center mb-12 lg:mb-16`}>{steps.heading}</h2>
        <StepCards steps={steps.steps} />
        <div className="text-center mt-10 lg:mt-14">
          <JoinLink
            source="steps_join"
            className={`${BUTTON} !h-auto px-10 py-4 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full text-lg`}
          >
            {cta.join}
            <ArrowDown />
          </JoinLink>
        </div>
      </div>
    </section>
  );
}

export function OfferTeam() {
  const { who } = useOffer().content;
  const { brandName } = useLanding();
  return (
    <section id="team" className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <h2 className={`${HEADING} text-white text-center mb-10 lg:mb-14`}>{who.heading}</h2>
        <div className="flex items-center justify-center gap-4 mb-10">
          <img
            src={ben}
            alt="Ben"
            className="w-16 h-16 rounded-full object-cover border-2 border-amber-400"
          />
          <p className="text-white text-left">
            <span className="block font-bold text-lg">Ben, from {brandName}</span>
            <span className="block text-white/70 text-sm">The desk your tenants message</span>
          </p>
        </div>
        <TeamCarousel />
        <div className="flex flex-wrap justify-center gap-2.5">
          {who.lines.map((line) => (
            <span
              key={line}
              className="inline-flex items-center gap-1.5 rounded-full bg-slate-700/70 border border-slate-600 px-3.5 py-1.5 text-sm font-medium text-white/90"
            >
              <CheckCircle className="w-4 h-4 text-amber-400" /> {line}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

const WORK_ICONS = [Droplets, Zap, KeyRound, Paintbrush, Wrench];

export function OfferWork() {
  const { work, agents } = useOffer().content;
  return (
    <section className="bg-slate-50 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-6xl mx-auto grid lg:grid-cols-5 gap-8 lg:gap-12 items-start">
        <div className="lg:col-span-3">
          <h2 className="text-3xl md:text-4xl font-bold text-slate-900 mb-3">{work.heading}</h2>
          <p className="text-slate-500 text-lg mb-6">{work.lead}</p>
          <ul className="grid sm:grid-cols-2 gap-3">
            {work.items.map((item, i) => {
              const Icon = WORK_ICONS[i % WORK_ICONS.length]!;
              return (
                <li
                  key={item.title}
                  className="flex items-start gap-3 bg-white rounded-2xl border border-slate-200 p-4"
                >
                  <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-slate-800 text-amber-400 shrink-0">
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="font-semibold text-slate-900 leading-snug pt-1.5">
                    {item.title}
                    {item.text && (
                      <span className="block font-medium text-sm text-slate-500 mt-0.5">{item.text}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="lg:col-span-2 bg-slate-800 rounded-3xl p-8 lg:p-10 text-white">
          <span className="flex items-center justify-center w-12 h-12 rounded-2xl bg-amber-400 text-slate-900 mb-5">
            <Building2 className="w-6 h-6" />
          </span>
          <h2 className="text-2xl md:text-3xl font-bold mb-3">{agents.heading}</h2>
          <p className="text-white/70 text-lg">{agents.text}</p>
        </div>
      </div>
    </section>
  );
}

export function OfferQuestions() {
  const { before, faq } = useOffer().content;
  return (
    <section id="faq" className="bg-white px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto grid lg:grid-cols-2 gap-12 lg:gap-16">
        <div>
          <h2 className="text-3xl md:text-4xl font-bold text-slate-900 mb-8">{before.heading}</h2>
          <ul className="space-y-5">
            {before.items.map((item) => (
              <li key={item.title} className="flex items-start gap-4">
                <span className="flex items-center justify-center w-9 h-9 rounded-full bg-amber-100 text-amber-700 shrink-0">
                  <Info className="w-5 h-5" />
                </span>
                <div className="pt-1">
                  <h3 className="font-bold text-slate-900 text-lg leading-snug">{item.title}</h3>
                  {item.text && <p className="text-slate-600 mt-1">{item.text}</p>}
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="text-3xl md:text-4xl font-bold text-slate-900 mb-8">{faq.heading}</h2>
          <div className="space-y-3">
            {faq.items.map((item) => (
              <details
                key={item.q}
                className="group rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4"
              >
                <summary className="flex items-center justify-between gap-4 cursor-pointer list-none font-bold text-slate-900 text-lg [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <ChevronDown className="w-5 h-5 text-slate-400 shrink-0 transition-transform group-open:rotate-180" />
                </summary>
                <p className="text-slate-600 mt-3">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** A phone's bar once the hero has gone: the price, the founding line, and the way to the form. */
export function OfferStickyBar({ founding }: { founding: string }) {
  const { phoneE164 } = useLanding();
  const { price, cta } = useOffer().content;
  const clicked = useCtaClick();
  return (
    <StickyShell until={JOIN}>
      <div className="flex items-center gap-3 px-4 pt-3.5 pb-1">
        <span className="text-2xl font-extrabold text-amber-400 leading-none">{price.figure}</span>
        <div className="min-w-0 leading-tight">
          <p className="text-white text-sm font-bold leading-none">{price.per}</p>
          <p className="text-[11px] text-slate-400 leading-snug mt-1">{founding}</p>
        </div>
      </div>
      <div className="p-3 pb-4 flex gap-3">
        <JoinLink
          source="sticky_join"
          className={`${STICKY_BUTTON} bg-amber-400 hover:bg-amber-500 text-slate-900`}
        >
          {cta.join}
          <ArrowDown />
        </JoinLink>
        <a
          href={`tel:${phoneE164}`}
          onClick={() => clicked('sticky_call')}
          aria-label="Call us"
          className={`${STICKY_BUTTON} !flex-none border border-white/30 text-white`}
        >
          <Phone />
        </a>
      </div>
    </StickyShell>
  );
}
