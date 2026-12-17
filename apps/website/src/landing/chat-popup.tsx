import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { BadgeCheck, MessageCircle, ScanLine, ShieldCheck, Star, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useCtaClick, useLanding, whatsappUrl } from './context';
import { GUARANTEE_SHORT } from './guarantee';
import ben from './images/ben-estimator.webp';
import { AxaLogo } from './parts';

const SEEN_KEY = 'hs_chat_popup_seen';
const ARM_AFTER_MS = 3000;
/** How fast an upward flick must be, in pixels a millisecond, to read as reaching for the back button. */
const FLICK = 1.2;

function seen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    sessionStorage.setItem(SEEN_KEY, '1');
  } catch {
    // Private browsing can refuse storage; the pop-up still shows only once on this page.
  }
}

/** Offers a chat, once a visit, to someone about to leave: the pointer goes out at the top, or a phone is flicked back up. */
export function ChatPopup() {
  const { whatsappDigits, showcase } = useLanding();
  const clicked = useCtaClick();
  const [open, setOpen] = useState(false);
  const count = useRef(clicked);
  count.current = clicked;
  const chat = whatsappUrl(whatsappDigits, 'Hi, I just have a quick question about your handyman service');

  useEffect(() => {
    if (seen()) return;
    const stop = new AbortController();
    let armed = false;
    const arm = setTimeout(() => {
      armed = true;
    }, ARM_AFTER_MS);
    const show = (): void => {
      if (!armed) return;
      stop.abort();
      markSeen();
      setOpen(true);
      count.current('chat_popup_shown');
    };
    document.addEventListener(
      'mouseout',
      (event) => {
        if (event.clientY <= 0 && !event.relatedTarget) show();
      },
      { signal: stop.signal },
    );
    let last = { y: window.scrollY, at: Date.now() };
    window.addEventListener(
      'scroll',
      () => {
        const now = { y: window.scrollY, at: Date.now() };
        const speed = (last.y - now.y) / (now.at - last.at || 1);
        if (now.y > 300 && speed > FLICK) show();
        last = now;
      },
      { signal: stop.signal, passive: true },
    );
    return () => {
      stop.abort();
      clearTimeout(arm);
    };
  }, []);

  const close = (source: string): void => {
    clicked(source);
    setOpen(false);
  };

  return (
    <AnimatePresence>
      {open && (
        <m.div
          className="fixed inset-0 z-[10000] flex items-center justify-center px-4 py-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25 }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close('chat_popup_close');
          }}
        >
          <div
            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
            onClick={() => close('chat_popup_backdrop')}
            aria-hidden="true"
          />
          <m.div
            role="dialog"
            aria-modal="true"
            aria-label="Chat with a handyman"
            initial={{ y: 24, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 24, opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
            className="relative w-full max-w-md sm:max-w-2xl max-h-[92vh] overflow-y-auto bg-slate-50 text-slate-900 rounded-3xl shadow-2xl antialiased"
          >
            <button
              type="button"
              autoFocus
              onClick={() => close('chat_popup_close')}
              aria-label="Close"
              className="absolute top-4 right-4 z-10 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-200/70 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
            >
              <X className="w-5 h-5" strokeWidth={2.5} />
            </button>

            <div className="grid sm:grid-cols-[1fr_auto]">
              <div className="px-6 pt-7 pb-6 sm:px-8 sm:py-9">
                <div className="flex items-center gap-3 mb-5">
                  <div className="relative shrink-0">
                    <div className="w-12 h-12 rounded-full overflow-hidden border-2 border-[#7DB00E]">
                      <img src={ben} alt="Ben" className="w-full h-full object-cover" />
                    </div>
                    <span
                      className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#7DB00E] ring-2 ring-slate-50"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="leading-tight">
                    <p className="text-[15px] font-extrabold">Ben</p>
                    <p className="text-[12px] font-semibold text-slate-900/50">
                      Handyman · usually replies in minutes
                    </p>
                  </div>
                </div>

                <p className="text-[12px] font-bold uppercase tracking-[0.16em] mb-2 text-[#5a8209]">
                  Before you go
                </p>
                <h2 className="text-[1.9rem] sm:text-[2.1rem] leading-[1.07] font-extrabold tracking-tight">
                  Just want to <span className="hand-underline text-[#5a8209]">chat</span> with a handyman?
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-slate-900/70">
                  Ask us anything — no forms, no pressure.
                </p>

                <div className="mt-6 space-y-3">
                  <a
                    href={chat}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => close('chat_popup_whatsapp')}
                    className="sm:hidden w-full inline-flex items-center justify-center gap-2.5 rounded-full px-6 py-4 text-base font-extrabold text-white bg-[#25D366] shadow-[0_10px_25px_-5px_rgba(37,211,102,0.4)] transition-transform active:scale-[0.98]"
                  >
                    <MessageCircle className="w-5 h-5" strokeWidth={2.6} />
                    Chat on WhatsApp
                  </a>
                  <button
                    type="button"
                    onClick={() => close('chat_popup_decline')}
                    className="w-full text-center text-sm font-semibold py-1 underline underline-offset-4 text-slate-900/50 decoration-slate-900/20"
                  >
                    No, I'm just looking
                  </button>
                </div>
              </div>

              {/* A computer cannot open the phone's WhatsApp, so wide screens get a code to scan instead. */}
              <div className="hidden sm:flex sm:flex-col items-center justify-center gap-4 sm:px-8 sm:py-9 sm:border-l border-slate-200 bg-[rgba(125,176,14,0.06)]">
                <div className="rounded-2xl bg-white p-3 shadow-md border border-slate-200 shrink-0">
                  <QRCodeSVG
                    value={chat}
                    size={132}
                    level="M"
                    marginSize={0}
                    fgColor="#0f172a"
                    className="block"
                  />
                </div>
                <div className="text-left sm:text-center max-w-[180px]">
                  <div className="inline-flex items-center gap-1.5 text-[13px] font-extrabold">
                    <ScanLine className="w-4 h-4 text-[#5a8209]" strokeWidth={2.5} />
                    Scan to chat
                  </div>
                  <p className="mt-1 text-[12px] leading-snug font-medium text-slate-900/55">
                    Point your phone camera here to open WhatsApp
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-3 sm:gap-6 border-t border-slate-200 bg-white/70 px-4 sm:px-6 py-3.5 text-[10px] sm:text-[11px] font-bold text-slate-900/60">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-[#5a8209]" strokeWidth={2.4} />
                £2M insured
                <AxaLogo className="w-3.5 h-3.5 shrink-0 rounded-[1.5px]" />
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <Star className="w-3.5 h-3.5 shrink-0 fill-amber-400 text-amber-400" strokeWidth={2.4} />
                {showcase.reviews ? `${showcase.reviews.rating.toFixed(1)} Google` : 'Google reviews'}
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <BadgeCheck className="w-3.5 h-3.5 shrink-0 text-[#5a8209]" strokeWidth={2.4} />
                {GUARANTEE_SHORT}
              </span>
            </div>
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
