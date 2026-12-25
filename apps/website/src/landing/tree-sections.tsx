/** The tree surgeon page's own sections, drawn in the landing pages' styles beside the parts they share. */
import { CheckCircle, ChevronDown, Info, MessageCircle, Phone, Shield } from 'lucide-react';
import { commonQuestions, TREE_CLAIMS, TREE_PATH, TREE_TOWNS, treeWhatsAppText } from '../content/tree-work';
import type { TreeContent } from './config';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import { StepCards } from './home-sections';
import { LeadForm } from './lead-form';
import { AxaLogo, BUTTON, HERO_BUTTON, WhatsAppIcon } from './parts';
import { STICKY_BUTTON, StickyShell } from './sticky-bar';

const HEADING = 'text-3xl md:text-4xl lg:text-5xl font-bold';

export function useTree(): TreeContent {
  const { tree } = useLanding();
  if (!tree) throw new Error('useTree is used outside the tree surgeon page');
  return tree;
}

/** The trust row: only what the business can back. The team and insurance claims show once their words are filled in. */
function TreeTrust() {
  const { hero } = useTree();
  return (
    <div className="flex flex-wrap items-center justify-center lg:justify-start gap-6 text-white/80">
      {hero.trust.map((line) => (
        <div key={line} className="flex items-center gap-2">
          <CheckCircle className="w-5 h-5 text-amber-400" />
          <span>{line}</span>
        </div>
      ))}
      {TREE_CLAIMS.team && (
        <div className="flex items-center gap-2">
          <MessageCircle className="w-5 h-5 text-amber-400" />
          <span>{TREE_CLAIMS.team}</span>
        </div>
      )}
      {TREE_CLAIMS.insurance && (
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-amber-400" />
          <span>{TREE_CLAIMS.insurance}</span>
          <AxaLogo className="w-4 h-4 rounded-[2px]" />
        </div>
      )}
    </div>
  );
}

export function TreeHero() {
  const { phoneE164, whatsappDigits } = useLanding();
  const { hero } = useTree();
  const clicked = useCtaClick();
  return (
    <section
      id="hero"
      className="relative px-4 lg:px-8 py-12 lg:py-20 font-medium min-h-[600px] lg:min-h-[750px] flex items-center overflow-hidden"
    >
      <div className="max-w-7xl mx-auto relative z-10 w-full">
        <div className="grid lg:grid-cols-2 gap-12 items-center">
          <div className="text-center lg:text-left order-2 lg:order-1">
            <p className="text-amber-400 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-4">
              {hero.eyebrow}
            </p>
            <h1 className="font-bold leading-[0.95] mb-6 max-w-3xl mx-auto lg:mx-0">
              <span className="block text-5xl md:text-6xl lg:text-7xl xl:text-8xl text-white mb-2 drop-shadow-xl">
                {hero.town}
              </span>
              <span className="block text-3xl md:text-4xl lg:text-5xl xl:text-6xl text-amber-400 mb-4 drop-shadow-lg">
                {hero.kind}
              </span>
              <span className="block text-lg md:text-xl lg:text-2xl xl:text-3xl text-slate-200 font-medium drop-shadow-md">
                {hero.services}
              </span>
            </h1>
            <p className="text-xl text-slate-200 font-medium mb-10 max-w-xl mx-auto lg:mx-0 drop-shadow-md [text-wrap:balance]">
              {hero.lede}
            </p>
            <div className="flex flex-col sm:flex-row gap-4 max-w-xl mx-auto lg:mx-0 mb-10 text-xl md:text-2xl">
              <a
                href={`tel:${phoneE164}`}
                onClick={() => clicked('hero_call')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full shadow-lg shadow-amber-400/20`}
              >
                {hero.call}
              </a>
              <a
                href={whatsappUrl(whatsappDigits, treeWhatsAppText())}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => clicked('hero_whatsapp')}
                className={`${HERO_BUTTON} flex-1 py-4 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full shadow-lg shadow-green-500/20`}
              >
                <WhatsAppIcon />
                {hero.photo}
              </a>
            </div>
            <TreeTrust />
          </div>
          <div className="order-1 lg:order-2 hidden lg:flex justify-end animate-enter-right">
            <LeadForm />
          </div>
        </div>
      </div>
    </section>
  );
}

/** The phone sees no form in the hero, so it gets one here, under the hero's buttons. */
export function TreePhoneForm() {
  return (
    <section className="lg:hidden bg-slate-900 px-4 pb-12 flex justify-center">
      <LeadForm />
    </section>
  );
}

export function TreeBefore() {
  const { before } = useTree();
  return (
    <section id="before" className="bg-white px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <h2 className={`${HEADING} text-slate-900 mb-4`}>{before.heading}</h2>
        <p className="text-lg text-slate-600 mb-10 max-w-3xl">{before.lead}</p>
        <ul className="grid md:grid-cols-3 gap-6">
          {before.items.map((item) => (
            <li key={item.title} className="rounded-3xl bg-slate-50 border border-slate-200 p-6">
              <span className="flex items-center justify-center w-10 h-10 rounded-full bg-amber-100 text-amber-700 mb-4">
                <Info className="w-5 h-5" />
              </span>
              <h3 className="font-bold text-slate-900 text-xl mb-2">{item.title}</h3>
              <p className="text-slate-600">{item.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function TreeSteps() {
  const { steps } = useTree();
  return (
    <section id="how" className="bg-slate-800 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <h2 className={`${HEADING} text-white text-center mb-3`}>{steps.heading}</h2>
        <p className="text-white/70 text-lg text-center mb-12">{steps.lead}</p>
        <StepCards steps={steps.steps} />
      </div>
    </section>
  );
}

export function TreeWork() {
  const { work } = useTree();
  return (
    <section id="services" className="bg-slate-50 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <h2 className={`${HEADING} text-slate-900 mb-3`}>{work.heading}</h2>
        <p className="text-lg text-slate-600 mb-10">{work.lead}</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {work.items.map((item) => (
            <div key={item.title} className="rounded-3xl bg-white border border-slate-200 p-6 shadow-sm">
              <h3 className="font-bold text-slate-900 text-xl mb-2">{item.title}</h3>
              <p className="text-slate-600">{item.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function TreeAreas() {
  const { areas } = useTree();
  return (
    <section id="areas" className="bg-white px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-6xl mx-auto">
        <h2 className={`${HEADING} text-slate-900 mb-3`}>{areas.heading}</h2>
        <p className="text-lg text-slate-600 mb-8">{areas.lead}</p>
        <ul className="flex flex-wrap gap-3">
          {TREE_TOWNS.map((town) => (
            <li key={town.slug}>
              <a
                href={`/${TREE_PATH}/${town.slug}`}
                className="inline-flex items-center rounded-full border border-slate-300 bg-white px-5 py-2.5 font-semibold text-slate-800 hover:border-amber-400 hover:bg-amber-50 transition-colors"
              >
                {town.name}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function TreeQuestions() {
  const { faq } = useTree();
  const { brandName } = useLanding();
  return (
    <section id="faq" className="bg-slate-50 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-3xl mx-auto">
        <h2 className={`${HEADING} text-slate-900 mb-8`}>{faq.heading}</h2>
        <div className="space-y-3">
          {commonQuestions('Nottingham', brandName).map((item) => (
            <details key={item.q} className="group rounded-2xl border border-slate-200 bg-white px-5 py-4">
              <summary className="flex items-center justify-between gap-4 cursor-pointer list-none font-bold text-slate-900 text-lg [&::-webkit-details-marker]:hidden">
                {item.q}
                <ChevronDown className="w-5 h-5 text-slate-400 shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              <p className="text-slate-600 mt-3">{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function TreeClosing() {
  const { phoneE164, whatsappDigits } = useLanding();
  const { cta } = useTree();
  const clicked = useCtaClick();
  return (
    <section className="relative overflow-hidden bg-slate-900 px-4 lg:px-8 py-16 lg:py-24 text-center">
      <div className="absolute top-0 right-0 w-1/2 h-full bg-amber-500/10 blur-[120px] rounded-full pointer-events-none" />
      <div className="relative max-w-3xl mx-auto">
        <h2 className={`${HEADING} text-white mb-4 [text-wrap:balance]`}>{cta.headline}</h2>
        <p className="text-white/70 text-lg mb-8">{cta.sub}</p>
        <div className="flex flex-col sm:flex-row gap-4 justify-center">
          <a
            href={whatsappUrl(whatsappDigits, treeWhatsAppText())}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => clicked('closing_whatsapp')}
            className={`${BUTTON} h-14 px-8 bg-green-500 hover:bg-green-600 text-white font-bold rounded-full text-lg`}
          >
            <WhatsAppIcon />
            {cta.photo}
          </a>
          <a
            href={`tel:${phoneE164}`}
            onClick={() => clicked('closing_call')}
            className={`${BUTTON} h-14 px-8 bg-amber-400 hover:bg-amber-500 text-slate-900 font-bold rounded-full text-lg`}
          >
            <Phone />
            {cta.call}
          </a>
        </div>
      </div>
    </section>
  );
}

/** A phone's bar once the hero has gone: the photo on WhatsApp and the call. */
export function TreeStickyBar() {
  const { phoneE164, whatsappDigits } = useLanding();
  const { hero } = useTree();
  const clicked = useCtaClick();
  return (
    <StickyShell>
      <div className="p-3 pb-4 flex gap-3">
        <a
          href={`tel:${phoneE164}`}
          onClick={() => clicked('sticky_call')}
          className={`${STICKY_BUTTON} bg-amber-400 hover:bg-amber-500 text-slate-900`}
        >
          <Phone />
          {hero.call}
        </a>
        <a
          href={whatsappUrl(whatsappDigits, treeWhatsAppText())}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => clicked('sticky_whatsapp')}
          className={`${STICKY_BUTTON} bg-[#25D366] hover:bg-[#20bd5a] text-white`}
        >
          <MessageCircle />
          {hero.photo}
        </a>
      </div>
    </StickyShell>
  );
}
