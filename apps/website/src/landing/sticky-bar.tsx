import { type ReactNode, useEffect, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { MessageCircle, Phone } from 'lucide-react';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import ben from './images/ben-estimator.webp';
import { BUTTON, Stars } from './parts';

/** How far down the page the bar appears. */
const SHOW_AFTER_PX = 600;

export const STICKY_BUTTON = `${BUTTON} flex-1 px-4 font-bold rounded-xl text-sm`;

/**
 * The bar a phone keeps at the foot of the screen once the visitor has scrolled. With `until`, it
 * steps aside while the element of that id is on screen, so it never covers what it points at.
 */
export function StickyShell({ until, children }: { until?: string; children: ReactNode }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const look = (): void => {
      const top = until ? document.getElementById(until)?.getBoundingClientRect().top : undefined;
      setShown(window.scrollY > SHOW_AFTER_PX && (top === undefined || top > window.innerHeight * 0.6));
    };
    look();
    window.addEventListener('scroll', look, { passive: true });
    return () => window.removeEventListener('scroll', look);
  }, [until]);

  return (
    <AnimatePresence>
      {shown && (
        <m.div
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 20, opacity: 0 }}
          transition={{ duration: 0.4, ease: 'easeInOut' }}
          className="fixed bottom-0 left-0 right-0 z-[9999] lg:hidden"
        >
          <div className="relative bg-slate-900 shadow-2xl border-t border-slate-700/50">
            <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-slate-800 rounded-full px-6 py-1 border border-slate-700 shadow-lg" />
            <div className="absolute top-2 left-3 w-1.5 h-1.5 bg-slate-700 rounded-full shadow-inner opacity-50" />
            <div className="absolute top-2 right-3 w-1.5 h-1.5 bg-slate-700 rounded-full shadow-inner opacity-50" />
            {children}
          </div>
        </m.div>
      )}
    </AnimatePresence>
  );
}

export function StickyBar() {
  const { brandName, phoneE164, whatsappDigits } = useLanding();
  const clicked = useCtaClick();
  return (
    <StickyShell>
      <a
        href={whatsappUrl(whatsappDigits, 'Hi, I have a question about your handyman service')}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => clicked('sticky_ben_whatsapp')}
        aria-label="Message Ben on WhatsApp"
        className="flex items-center gap-2.5 px-3 pt-3 pb-2"
      >
        <div className="relative shrink-0">
          <div className="w-8 h-8 rounded-full overflow-hidden border-2 border-[#7DB00E]">
            <img src={ben} alt="Ben" className="w-full h-full object-cover" />
          </div>
          <span
            className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#7DB00E] ring-2 ring-slate-900"
            aria-hidden="true"
          />
        </div>
        <div className="min-w-0 leading-tight flex-1">
          <p className="text-white text-sm font-bold leading-none truncate">
            Ben <span className="text-[#7DB00E] text-xs font-normal">from {brandName}</span>
          </p>
          <p className="text-[11px] text-slate-400 leading-none mt-1 truncate">Questions? Tap to chat</p>
        </div>
        <div className="flex flex-col items-end leading-none shrink-0">
          <div className="flex gap-0.5 mb-1">
            <Stars className="w-2.5 h-2.5 text-amber-400 fill-amber-400" />
          </div>
          <span className="text-[10px] text-slate-300 font-bold tracking-wide">GOOGLE REVIEWS</span>
        </div>
      </a>

      <div className="p-3 pb-4 flex gap-3">
        <a
          href={`tel:${phoneE164}`}
          onClick={() => clicked('sticky_call')}
          className={`${STICKY_BUTTON} bg-amber-400 hover:bg-amber-500 text-slate-900`}
        >
          <Phone />
          Call Now
        </a>
        <a
          href={whatsappUrl(whatsappDigits)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => clicked('sticky_whatsapp')}
          className={`${STICKY_BUTTON} bg-[#25D366] hover:bg-[#20bd5a] text-white`}
        >
          <MessageCircle />
          WhatsApp
        </a>
      </div>
    </StickyShell>
  );
}
