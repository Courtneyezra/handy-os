/**
 * Preview-only prototype of the handyman's Work tab, in the style of the offer and the quote pages:
 * dark, one thumb, icons over words, the most urgent first. Not wired to the API; the cards open the
 * offer and quote prototypes. Every person and job here is invented.
 */
import { Avatar } from '@handy-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import holePhoto from './media/hole-in-wall.png';
import mouldPhoto from './media/mould-on-grout.jpg';

export const css = `
.w-phone{position:relative;width:100%;height:100dvh;display:flex;flex-direction:column;background:var(--slate-900);color:var(--white);font-family:var(--font-sans)}
.w-top{display:flex;align-items:center;gap:6px;padding:8px 12px 4px}
.w-top h1{margin:0;font-size:22px;font-weight:800}
.w-me{flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center;margin-left:-6px;border:0;padding:0;background:none;border-radius:50%;cursor:pointer}
.w-me:focus-visible,.w-card:focus-visible,.w-tab:focus-visible,.w-x:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.w-glance{margin:0 18px 6px;font-size:14px;color:var(--slate-300)}
.w-glance b{color:var(--amber-400)}
.w-body{flex:1;min-height:0;overflow-y:auto;padding:4px 14px 16px;display:flex;flex-direction:column;gap:18px}
.w-sec{display:flex;flex-direction:column;gap:8px}
.w-sechead{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--slate-400)}
.w-sechead i{min-width:20px;height:20px;padding:0 6px;box-sizing:border-box;border-radius:999px;background:var(--slate-700);color:var(--white);font-style:normal;font-size:11px;display:inline-flex;align-items:center;justify-content:center}
.w-sec.hot .w-sechead{color:var(--amber-400)}
.w-sec.hot .w-sechead i{background:var(--amber-400);color:var(--slate-900)}
.w-card{display:flex;align-items:center;gap:12px;min-height:76px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-800);color:var(--white);text-decoration:none;border:1px solid transparent}
.w-card.offer{border-color:var(--amber-400)}
.w-thumb{flex:none;width:60px;height:60px;border-radius:12px;object-fit:cover;background:var(--slate-700)}
.w-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.w-title{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.w-pay{display:flex;align-items:baseline;gap:5px}
.w-pay small{font-size:12px;font-weight:700;color:var(--amber-400)}
.w-pay b{font-size:22px;font-weight:800;color:var(--amber-400);line-height:1}
.w-pay span{font-size:13px;font-weight:600;color:var(--white)}
.w-meta{font-size:12px;color:var(--slate-400);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.w-picks{display:flex;gap:4px}
.w-picks svg{width:16px;height:16px;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.w-picks .met{stroke:var(--good-bg)}
.w-picks .miss{stroke:var(--amber-400)}
.w-ring{flex:none;position:relative;width:48px;height:48px}
.w-ring svg{width:48px;height:48px;transform:rotate(-90deg)}
.w-ring b{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800}
.w-progress{display:flex;gap:3px;margin-top:2px}
.w-progress i{width:18px;height:4px;border-radius:2px;background:var(--slate-600)}
.w-progress i.ok{background:var(--good-bg)}
.w-progress i.unsure{background:var(--amber-400)}
.w-state{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:700}
.w-state.warn{color:var(--amber-400)}
.w-state.good{color:var(--good-bg)}
.w-state svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.w-day{flex:none;width:60px;height:60px;border-radius:12px;background:var(--slate-900);border:1px solid var(--slate-700);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
.w-day b{font-size:17px;font-weight:800}
.w-day span{font-size:11px;color:var(--slate-400);font-weight:700;text-transform:uppercase}
.w-day svg{width:24px;height:24px;fill:none;stroke:var(--slate-300);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.w-day.today{border-color:var(--amber-400)}
.w-day.today span{color:var(--amber-400)}
.w-chev{flex:none;width:18px;height:18px;fill:none;stroke:var(--slate-500);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.w-empty{padding:16px;border-radius:var(--radius-inset);border:1px dashed var(--slate-700);color:var(--slate-400);font-size:14px;text-align:center}
.w-tabs{display:flex;justify-content:space-around;padding:6px 8px 10px;border-top:1px solid var(--slate-800);background:var(--slate-900)}
.w-tab{position:relative;flex:1;max-width:110px;min-height:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border:0;border-radius:14px;background:none;color:var(--slate-400);font:inherit;font-size:11px;font-weight:700;text-decoration:none;cursor:pointer}
.w-tab svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.w-tab[aria-current="page"]{color:var(--amber-400)}
.w-tab .w-badge{position:absolute;top:6px;left:calc(50% + 6px);min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:999px;background:var(--amber-400);color:var(--slate-900);font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center}
.w-sheet{position:absolute;left:0;right:0;bottom:0;z-index:5;display:flex;flex-direction:column;gap:10px;padding:16px 18px 20px;background:var(--slate-800);border-radius:20px 20px 0 0;border-top:1px solid var(--slate-600)}
.w-sheetrow{display:flex;align-items:center;justify-content:space-between}
.w-x{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:var(--slate-700);color:var(--white);cursor:pointer}
.w-x svg,.w-menu svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.w-menu{display:flex;flex-direction:column;gap:6px}
.w-menu a{display:flex;align-items:center;gap:12px;min-height:56px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-900);color:var(--white);font-weight:700;text-decoration:none}
.w-menu svg{color:var(--amber-400)}
.w-toast{display:flex;align-items:center;gap:8px;margin:0 14px 8px;padding:10px 12px;border-radius:12px;background:var(--good-bg);color:var(--good);font-size:14px;font-weight:700;animation:w-in .3s ease-out both}
.w-toast svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
@keyframes w-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.w-toast{animation:none}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

export const Icon = ({ children, className }: { children: ReactNode; className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);
const CHEV = (
  <Icon className="w-chev">
    <path d="M9 6l6 6-6 6" />
  </Icon>
);
/** His four picks as icons only; green when the job meets one, amber when it misses. */
const PICK_ICONS: Record<string, ReactNode> = {
  close: <path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />,
  short: (
    <>
      <circle cx="12" cy="13" r="7" />
      <path d="M12 10v3l2 2M10 3h4" />
    </>
  ),
  parking: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M10 16V8h3a2.5 2.5 0 0 1 0 5h-3" />
    </>
  ),
  kit: (
    <>
      <rect x="3" y="8" width="18" height="11" rx="2" />
      <path d="M9 8V5h6v3M3 13h18" />
    </>
  ),
};
const PICK_WORDS: Record<string, string> = {
  close: 'close',
  short: 'short',
  parking: 'parking',
  kit: 'usual kit',
};

/** Invented work for the mock. */
const OFFERS = [
  {
    id: 'o1',
    title: 'Fix tap, patch wall hole',
    photo: tapPhoto,
    pay: '£63',
    work: '2½ hours',
    meta: '12 min · NG5 · this week',
    picks: { close: true, short: true, parking: true, kit: true },
    seconds: 24 * 60 + 18,
  },
];
const TO_CHECK = [
  {
    id: 'q1',
    title: 'Regrout the bathroom',
    photo: mouldPhoto,
    lines: ['ok', 'none', 'none'] as const,
    state: { tone: 'plain', text: '1 of 3 lines checked' },
  },
  {
    id: 'q2',
    title: 'Hang a curtain pole, fix a door',
    photo: holePhoto,
    lines: ['ok', 'unsure'] as const,
    state: { tone: 'warn', text: "Waiting for Alex's photo" },
  },
];
const WITH_CUSTOMER = [
  { id: 'c1', title: 'Fit a new kitchen tap', meta: 'Sent 2 hours ago · NG3', pay: '£38' },
];
const BOOKED = [
  { id: 'b1', day: 'Today', date: '9', title: 'Shelves in the box room', meta: 'Morning · NG7', pay: '£50' },
  { id: 'b2', day: 'Thu', date: '15', title: 'Fix tap, patch wall hole', meta: 'Morning · NG5', pay: '£63' },
];

function Ring({ seconds }: { seconds: number }) {
  const c = 2 * Math.PI * 20;
  const left = Math.max(0, seconds);
  return (
    <span className="w-ring" role="img" aria-label={`${Math.ceil(left / 60)} minutes left to decide`}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="20" fill="none" stroke="var(--slate-700)" strokeWidth="5" />
        <circle
          cx="24"
          cy="24"
          r="20"
          fill="none"
          stroke="var(--amber-400)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${(c * left) / 1800} ${c}`}
        />
      </svg>
      <b aria-hidden="true">{Math.ceil(left / 60)}m</b>
    </span>
  );
}

/** The app's three places, in thumb reach. */
export function TabBar({ current, work = 0 }: { current: 'work' | 'today' | 'messages'; work?: number }) {
  return (
    <nav className="w-tabs" aria-label="Your app">
      <a className="w-tab" href="/__variants?s=work" aria-current={current === 'work' ? 'page' : undefined}>
        <Icon>
          <rect x="3" y="7" width="18" height="13" rx="2" />
          <path d="M9 7V4h6v3M3 12h18" />
        </Icon>
        Work
        {work > 0 && <span className="w-badge">{work}</span>}
      </a>
      <a className="w-tab" href="/__variants?s=today" aria-current={current === 'today' ? 'page' : undefined}>
        <Icon>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" />
        </Icon>
        Today
      </a>
      <a
        className="w-tab"
        href="/__variants?s=messages"
        aria-current={current === 'messages' ? 'page' : undefined}
      >
        <Icon>
          <path d="M4 5h16v11H9l-5 4z" />
        </Icon>
        Messages
        <span className="w-badge">1</span>
      </a>
    </nav>
  );
}

export function WorkVariants() {
  const [left, setLeft] = useState(OFFERS[0]!.seconds);
  const [meOpen, setMeOpen] = useState(false);
  const empty = new URLSearchParams(window.location.search).get('empty') === '1';
  useEffect(() => {
    const id = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearInterval(id);
  }, []);
  // A quote waiting on Alex does not need him; only what he can act on now is counted.
  const needYou = empty ? 0 : OFFERS.length + TO_CHECK.filter((q) => q.state.tone !== 'warn').length;
  return (
    <div className="w-phone">
      <style>{css}</style>
      <header className="w-top">
        <button
          className="w-me"
          aria-label="Your account: profile and sign out"
          onClick={() => setMeOpen(true)}
        >
          <Avatar initials="SS" size={32} />
        </button>
        <h1>My work</h1>
      </header>
      {new URLSearchParams(window.location.search).get('sent') === '1' && (
        <p className="w-toast" role="status">
          <Icon>
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </Icon>
          Quote sent to Alex · now under With the customer
        </p>
      )}
      <p className="w-glance">
        {needYou ? (
          <>
            <b>{needYou} need you</b> · today, shelves in the box room
          </>
        ) : (
          'Nothing needs you. New offers land here.'
        )}
      </p>
      <main className="w-body">
        {empty ? (
          <div className="w-empty">No offers right now. We send the ones that fit your picks.</div>
        ) : (
          <>
            <section className="w-sec hot" aria-label="New offers">
              <h2 className="w-sechead">
                New offers <i>{OFFERS.length}</i>
              </h2>
              {OFFERS.map((o) => {
                const met = Object.values(o.picks).filter(Boolean).length;
                return (
                  <a key={o.id} className="w-card offer" href="/__variants?v=c">
                    <img className="w-thumb" src={o.photo} alt="" />
                    <span className="w-main">
                      <span className="w-title">{o.title}</span>
                      <span className="w-pay">
                        <small>About</small>
                        <b>{o.pay}</b>
                        <span>· {o.work}</span>
                      </span>
                      <span className="w-meta">{o.meta}</span>
                      <span className="w-picks" aria-label={`Fits ${met} of your 4 picks`}>
                        {Object.entries(o.picks).map(([k, ok]) => (
                          <svg key={k} viewBox="0 0 24 24" className={ok ? 'met' : 'miss'} aria-hidden="true">
                            {PICK_ICONS[k]}
                          </svg>
                        ))}
                        <span className="sr">
                          {Object.entries(o.picks)
                            .map(([k, ok]) => `${PICK_WORDS[k]} ${ok ? 'yes' : 'no'}`)
                            .join(', ')}
                        </span>
                      </span>
                    </span>
                    <Ring seconds={left} />
                  </a>
                );
              })}
            </section>

            <section className="w-sec hot" aria-label="Quotes to check">
              <h2 className="w-sechead">
                Quotes to check <i>{TO_CHECK.length}</i>
              </h2>
              {TO_CHECK.map((q) => (
                <a key={q.id} className="w-card" href="/__variants?s=quote&v=b&lean=1">
                  <img className="w-thumb" src={q.photo} alt="" />
                  <span className="w-main">
                    <span className="w-title">{q.title}</span>
                    <span className="w-progress" aria-hidden="true">
                      {q.lines.map((l, i) => (
                        <i key={i} className={l === 'none' ? '' : l} />
                      ))}
                    </span>
                    <span className={`w-state${q.state.tone === 'warn' ? ' warn' : ''}`}>
                      {q.state.tone === 'warn' && (
                        <Icon>
                          <circle cx="12" cy="12" r="9" />
                          <path d="M12 7v5l3 2" />
                        </Icon>
                      )}
                      {q.state.text}
                    </span>
                  </span>
                  {CHEV}
                </a>
              ))}
            </section>

            <section className="w-sec" aria-label="With the customer">
              <h2 className="w-sechead">
                With the customer <i>{WITH_CUSTOMER.length}</i>
              </h2>
              {WITH_CUSTOMER.map((c) => (
                <a key={c.id} className="w-card" href="/__variants?s=quote&v=b&lean=1">
                  <span className="w-day" aria-hidden="true">
                    <Icon>
                      <path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7" />
                    </Icon>
                  </span>
                  <span className="w-main">
                    <span className="w-title">{c.title}</span>
                    <span className="w-meta">{c.meta}</span>
                    <span className="w-state">Quote sent · about {c.pay} for you</span>
                  </span>
                  {CHEV}
                </a>
              ))}
            </section>

            <section className="w-sec" aria-label="Booked">
              <h2 className="w-sechead">
                Booked <i>{BOOKED.length}</i>
              </h2>
              {BOOKED.map((b) => (
                <a key={b.id} className="w-card" href="/__variants?s=quote&v=b&lean=1&stage=booked">
                  <span className={`w-day${b.day === 'Today' ? ' today' : ''}`}>
                    <span>{b.day}</span>
                    <b>{b.date}</b>
                  </span>
                  <span className="w-main">
                    <span className="w-title">{b.title}</span>
                    <span className="w-meta">{b.meta}</span>
                    <span className="w-state good">About {b.pay} · deposit paid</span>
                  </span>
                  {CHEV}
                </a>
              ))}
            </section>
          </>
        )}
      </main>
      <TabBar current="work" work={needYou} />
      {meOpen && (
        <div
          className="w-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Your account"
          onKeyDown={(e) => e.key === 'Escape' && setMeOpen(false)}
        >
          <div className="w-sheetrow">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Avatar initials="SS" size={40} />
              <b style={{ fontSize: 17 }}>Sam Sample</b>
            </span>
            <button className="w-x" autoFocus onClick={() => setMeOpen(false)} aria-label="Close">
              <Icon>
                <path d="M6 6l12 12M18 6L6 18" />
              </Icon>
            </button>
          </div>
          <nav className="w-menu" aria-label="Your account">
            <a href="/__variants?s=picks">
              <Icon>
                <circle cx="12" cy="8" r="3.5" />
                <path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5" />
              </Icon>
              My profile and picks
            </a>
            <a href="/">
              <Icon>
                <path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" />
              </Icon>
              Sign out
            </a>
          </nav>
        </div>
      )}
    </div>
  );
}
