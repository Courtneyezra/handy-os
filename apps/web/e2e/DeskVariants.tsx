/**
 * Preview-only prototype of Ben's desk, "Needs you": the exceptions queue in the handyman app's
 * style. Laptop first (rail, queue, the open item side by side); on a phone the queue and the item
 * are one screen each. One big next action per kind. Not wired to the API. Every person and job here
 * is invented. Kinds marked NEW are not in EXCEPTION_KINDS yet (the V1 money loop).
 */
import { Avatar } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import holePhoto from './media/hole-in-wall.png';
import mouldPhoto from './media/mould-on-grout.jpg';

const css = `
.d-app{display:flex;height:100dvh;background:var(--slate-900);color:var(--white);font-family:var(--font-sans)}
.d-rail{flex:none;width:76px;display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 0;border-right:1px solid var(--slate-800)}
.d-logo{width:40px;height:40px;border-radius:12px;background:var(--amber-400);color:var(--slate-900);display:flex;align-items:center;justify-content:center;font-weight:800;margin-bottom:10px}
.d-nav{position:relative;width:60px;min-height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;border:0;border-radius:14px;background:none;color:var(--slate-400);font:inherit;font-size:10px;font-weight:700;cursor:pointer;text-decoration:none}
.d-nav svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.d-nav[aria-current="page"]{background:var(--slate-800);color:var(--amber-400)}
.d-nav i{position:absolute;top:5px;right:8px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:999px;background:var(--amber-400);color:var(--slate-900);font-style:normal;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center}
.d-queue{flex:none;width:380px;display:flex;flex-direction:column;border-right:1px solid var(--slate-800);min-width:0}
.d-head{padding:16px 18px 8px}
.d-head h1{margin:0;font-size:24px;font-weight:800}
.d-head p{margin:4px 0 0;font-size:13px;color:var(--slate-400)}
.d-head p b{color:var(--amber-400)}
.d-filters{display:flex;gap:6px;padding:4px 18px 10px;overflow-x:auto;scrollbar-width:none}
.d-filter{flex:none;min-height:36px;padding:0 12px;border-radius:999px;border:1px solid var(--slate-700);background:none;color:var(--slate-300);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.d-filter[aria-pressed="true"]{background:var(--white);color:var(--slate-900);border-color:var(--white)}
.d-list{flex:1;overflow-y:auto;padding:0 10px 16px;display:flex;flex-direction:column;gap:6px}
.d-item{display:flex;gap:10px;padding:10px;border-radius:14px;border:1px solid transparent;background:var(--slate-800);color:var(--white);text-align:left;font:inherit;cursor:pointer}
.d-item[aria-current="true"]{border-color:var(--amber-400);background:#1e293b}
.d-item:focus-visible,.d-filter:focus-visible,.d-nav:focus-visible,.d-act:focus-visible,.d-sec:focus-visible,.d-pick:focus-visible,.d-back:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.d-kind{flex:none;width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center}
.d-kind svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.d-kind.red{background:rgba(248,113,113,.15);color:#f87171}
.d-kind.amber{background:rgba(251,191,36,.15);color:var(--amber-400)}
.d-kind.blue{background:rgba(96,165,250,.15);color:#60a5fa}
.d-kind.green{background:rgba(220,252,231,.12);color:var(--good-bg)}
.d-kind.grey{background:var(--slate-700);color:var(--slate-300)}
.d-imain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.d-itop{display:flex;align-items:baseline;gap:8px}
.d-ilabel{font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase}
.d-iwait{margin-left:auto;flex:none;font-size:12px;color:var(--slate-400)}
.d-iwait.late{color:#f87171;font-weight:700}
.d-ititle{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.d-isub{font-size:12px;color:var(--slate-400);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.d-new{font-size:9px;font-weight:800;padding:1px 6px;border-radius:6px;background:var(--amber-400);color:var(--slate-900);letter-spacing:.04em}
.d-detail{flex:1;min-width:0;display:flex;flex-direction:column}
.d-dtop{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid var(--slate-800)}
.d-dtop h2{margin:0;font-size:20px;font-weight:800}
.d-dtop span{font-size:13px;color:var(--slate-400)}
.d-back{display:none;width:44px;height:44px;border:0;border-radius:50%;background:var(--slate-800);color:var(--white);cursor:pointer;align-items:center;justify-content:center}
.d-back svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.d-icons{margin-left:auto;display:flex;gap:6px}
.d-ic{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-600);background:none;color:var(--white);cursor:pointer}
.d-ic svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.d-body{flex:1;overflow-y:auto;padding:16px 20px 20px;display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-content:start}
.d-card{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:16px;background:var(--slate-800)}
.d-card h3{margin:0;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--slate-400)}
.d-why{font-size:17px;font-weight:700;line-height:1.35}
.d-why small{display:block;margin-top:4px;font-size:13px;font-weight:500;color:var(--slate-300)}
.d-facts{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;font-size:14px}
.d-facts dt{color:var(--slate-400)}
.d-facts dd{margin:0;font-weight:600}
.d-photos{display:flex;gap:6px}
.d-photos img{width:72px;height:72px;border-radius:10px;object-fit:cover}
.d-thread{display:flex;flex-direction:column;gap:6px;max-height:360px;overflow-y:auto}
.d-msg{margin:0;max-width:85%;padding:8px 12px;border-radius:14px;font-size:14px;line-height:1.4}
.d-msg.in{align-self:flex-start;background:var(--white);color:var(--slate-900);border-bottom-left-radius:4px}
.d-msg.out{align-self:flex-end;background:var(--slate-700);border-bottom-right-radius:4px}
.d-msg.held{border:1px dashed var(--amber-400);background:none}
.d-msg small{display:block;font-size:11px;opacity:.7;margin-top:3px}
.d-ev{align-self:center;display:flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;border:1px solid var(--slate-700);background:var(--slate-900);color:var(--slate-300);font-size:12px;font-weight:600}
.d-ev svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.d-ev.warn{color:var(--amber-400)}
.d-ev.bad{color:#f87171}
.d-ev.good{color:var(--good-bg)}
.d-picks{display:flex;flex-direction:column;gap:6px}
.d-pick{display:flex;align-items:center;gap:10px;min-height:56px;padding:8px 10px;border-radius:12px;border:1px solid var(--slate-700);background:var(--slate-900);color:var(--white);font:inherit;text-align:left;cursor:pointer}
.d-pick[aria-checked="true"]{border-color:var(--amber-400)}
.d-pick small{display:block;font-size:12px;color:var(--slate-400)}
.d-times{display:flex;gap:8px}
.d-times div{flex:1;padding:10px;border-radius:12px;background:var(--slate-900);text-align:center}
.d-times b{display:block;font-size:20px}
.d-times span{font-size:12px;color:var(--slate-400)}
.d-times .ask{outline:2px solid var(--amber-400)}
.d-actbar{display:flex;align-items:center;gap:10px;padding:12px 20px;border-top:1px solid var(--slate-800)}
.d-act{min-height:56px;padding:0 26px;border:0;border-radius:999px;background:var(--amber-400);color:var(--slate-900);font:inherit;font-size:17px;font-weight:800;cursor:pointer}
.d-act:disabled{background:var(--slate-700);color:var(--slate-400);cursor:default}
.d-sec{min-height:56px;padding:0 20px;border-radius:999px;border:1px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:15px;font-weight:700;cursor:pointer}
.d-actbar .d-hint{margin-left:auto;font-size:12px;color:var(--slate-400)}
.d-done{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--slate-300)}
.d-done span{width:72px;height:72px;border-radius:50%;background:var(--good-bg);color:var(--good);display:flex;align-items:center;justify-content:center}
.d-done svg{width:40px;height:40px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
@media (max-width:899px){
  .d-rail{position:fixed;left:0;right:0;bottom:0;z-index:5;width:auto;height:64px;flex-direction:row;justify-content:space-around;padding:0 8px;border-right:0;border-top:1px solid var(--slate-800);background:var(--slate-900)}
  .d-logo{display:none}
  .d-app{padding-bottom:64px;box-sizing:border-box}
  .d-queue{width:100%;border-right:0}
  .d-app.open .d-queue{display:none}
  .d-app:not(.open) .d-detail{display:none}
  .d-back{display:flex}
  .d-body{grid-template-columns:minmax(0,1fr);padding:12px 14px}
  .d-actbar{flex-wrap:wrap;padding:10px 14px}
  .d-act{flex:1}
  .d-actbar .d-hint{width:100%;margin:0;text-align:center}
}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);
const ICON = {
  needs: <path d="M12 3l9 16H3zM12 10v4M12 17v.5" />,
  brief: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" />
    </>
  ),
  jobs: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V4h6v3" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4a3 3 0 0 1 0 6M21 20c0-2.6-1.6-4.8-4-5.6" />
    </>
  ),
  money: <path d="M16 6.5A4 4 0 0 0 9 9v9M7 13h7M6 18h12" />,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  call: (
    <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
  ),
  flag: <path d="M5 21V4h11l-2 4 2 4H5" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  receipt: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  tick: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  back: <path d="M15 6l-6 6 6 6" />,
  photo: (
    <>
      <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
};

type Ev = { text: string; tone?: 'warn' | 'bad' | 'good'; icon?: keyof typeof ICON };
type Msg = { dir: 'in' | 'out'; text: string; note?: string; held?: boolean };
interface Item {
  id: string;
  kind: string;
  label: string;
  tone: 'red' | 'amber' | 'blue' | 'green' | 'grey';
  icon: keyof typeof ICON;
  isNew?: boolean;
  title: string;
  sub: string;
  wait: string;
  late?: boolean;
  why: string;
  whySmall: string;
  facts: [string, string][];
  photos?: string[];
  timeline: (Ev | Msg)[];
  action: string;
  secondary: string[];
  hint?: string;
  panel?: 'reassign' | 'times';
}

/** Invented queue, most urgent first (EXCEPTION_URGENCY), then the longest wait. */
const QUEUE: Item[] = [
  {
    id: 'c1',
    kind: 'complaint',
    label: 'Complaint',
    tone: 'red',
    icon: 'flag',
    title: 'Shelves in the box room',
    sub: 'Riley · NG7 · Sam',
    wait: '2h',
    late: true,
    why: 'Riley says one shelf is not level',
    whySmall: 'Sent a photo this morning. Sam finished yesterday. Balance not yet paid.',
    facts: [
      ['Paid', '£40 deposit of £120'],
      ['Handyman', 'Sam Sample · 4.9'],
      ['Done', 'Yesterday, 12:10'],
    ],
    photos: [holePhoto],
    timeline: [
      { text: 'Job done · after photos', icon: 'tick', tone: 'good' },
      { dir: 'in', text: 'Hi, the middle shelf slopes, things roll off it. Can someone come back?' },
      { text: 'Complaint opened', icon: 'flag', tone: 'bad' },
    ],
    action: 'Send Sam back',
    secondary: ['Refund part', 'Reply'],
    hint: 'Free return visit. Riley picks a time from a link.',
  },
  {
    id: 'u1',
    kind: 'unassigned',
    label: 'Unassigned',
    tone: 'amber',
    icon: 'people',
    title: 'Replace a cracked window pane',
    sub: 'Morgan · NG6 · offers ran out',
    wait: '3h',
    late: true,
    why: 'Three handymen did not take it',
    whySmall: 'Two declined, one let it time out. Nobody else matches within 10 miles.',
    facts: [
      ['Pay', 'About £75 · 3 hours'],
      ['Wanted', 'This week'],
      ['Skills', 'Glazing'],
    ],
    photos: [tapPhoto],
    timeline: [
      { text: 'Offered to Jordan · declined', icon: 'people' },
      { text: 'Offered to Casey · declined', icon: 'people' },
      { text: 'Offered to Drew · timed out', icon: 'clock', tone: 'warn' },
    ],
    action: 'Offer to Sam',
    secondary: ['Widen to 15 miles', 'Tell Morgan'],
    panel: 'reassign',
  },
  {
    id: 'g1',
    kind: 'outside_guardrails',
    label: 'Outside the steps',
    tone: 'blue',
    icon: 'clock',
    title: 'Regrout the bathroom',
    sub: 'Alex · NG5 · Sam',
    wait: '40m',
    why: 'Sam asks for 4 hours, not 3',
    whySmall: 'His own limit is 3½ hours. He says the old grout is very hard and needs raking out.',
    facts: [
      ['Line', 'Regrout bath surround'],
      ['His pay at 4h', 'About £100'],
    ],
    photos: [mouldPhoto],
    timeline: [
      { text: 'Quote drafted · 3 hours', icon: 'clock' },
      { text: 'Sam changed it to 4 hours', icon: 'clock', tone: 'warn' },
    ],
    action: 'Approve 4 hours',
    secondary: ['Approve 3½ hours', 'Keep 3 hours'],
    panel: 'times',
  },
  {
    id: 'h1',
    kind: 'held',
    label: 'Held message',
    tone: 'grey',
    icon: 'chat',
    title: 'Fix tap, patch wall hole',
    sub: 'Alex · NG5',
    wait: '25m',
    why: 'Alex asked about parking; the reply is held',
    whySmall: 'The desk drafted a reply but a guard stopped it: it names a day before booking.',
    facts: [['Guard', 'No dates before booking']],
    timeline: [
      { dir: 'in', text: 'Is there parking near you? And could someone come Thursday?' },
      {
        dir: 'out',
        text: 'Yes, Sam can park outside. Thursday morning works.',
        note: 'Held · not sent',
        held: true,
      },
    ],
    action: 'Send without the day',
    secondary: ['Edit', 'Close'],
  },
  {
    id: 's1',
    kind: 'sign_off',
    label: 'Ready to sign off',
    tone: 'green',
    icon: 'tick',
    isNew: true,
    title: 'Fit a new kitchen tap',
    sub: 'Jamie · NG3 · Sam',
    wait: '1h',
    why: 'Done and paid in full',
    whySmall: 'After photos are in, no complaint, Jamie paid the balance. Signing off approves Sam’s pay.',
    facts: [
      ['Customer paid', '£95 in full'],
      ['Sam’s pay', '£38 labour + £24 tap at cost'],
    ],
    photos: [tapPhoto],
    timeline: [
      { text: 'Job done · after photos', icon: 'tick', tone: 'good' },
      { text: 'Balance paid', icon: 'money', tone: 'good' },
    ],
    action: 'Sign off · approve £62',
    secondary: ['Look at photos'],
  },
  {
    id: 'p1',
    kind: 'payout',
    label: 'Pay Sam',
    tone: 'green',
    icon: 'money',
    isNew: true,
    title: 'Sam Sample · 3 jobs',
    sub: 'Approved this week',
    wait: '1d',
    why: 'Sam is owed £187',
    whySmall: 'Pay him by bank transfer from the business account, then mark it paid here.',
    facts: [
      ['Kitchen tap', '£62'],
      ['Shelves', '£50'],
      ['Gutters', '£75'],
    ],
    timeline: [{ text: '3 payouts approved', icon: 'tick', tone: 'good' }],
    action: 'Mark £187 paid',
    secondary: ['Statement'],
    hint: 'Sam sees "Paid" in his app straight away.',
  },
  {
    id: 'r1',
    kind: 'receipt_to_check',
    label: 'Receipt',
    tone: 'grey',
    icon: 'receipt',
    title: 'Shelves in the box room',
    sub: 'Sam · 3 × shelf brackets',
    wait: '5h',
    why: 'Sam bought 3 brackets for £18.60',
    whySmall: 'Photo of the receipt attached. Paid back at cost once checked.',
    facts: [['Receipt', '3 × £6.20']],
    photos: [holePhoto],
    timeline: [{ text: 'Receipt added on the day', icon: 'receipt' }],
    action: 'Approve £18.60',
    secondary: ['Query'],
  },
];
const FILTERS = ['All', 'Money', 'Customers', 'Handymen'];
const FILTER_OF: Record<string, string> = {
  complaint: 'Customers',
  held: 'Customers',
  unassigned: 'Handymen',
  outside_guardrails: 'Handymen',
  sign_off: 'Money',
  payout: 'Money',
  receipt_to_check: 'Money',
};
const HANDYMEN = [
  { name: 'Sam Sample', note: '4 miles · free Thu · not offered yet', initials: 'SS' },
  { name: 'Robin Test', note: '9 miles · free Fri', initials: 'RT' },
];

function isMsg(x: Ev | Msg): x is Msg {
  return 'dir' in x;
}

export function DeskVariants() {
  const [filter, setFilter] = useState('All');
  const [open, setOpen] = useState<string>(QUEUE[0]!.id);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [done, setDone] = useState<Record<string, string>>({});
  const [pick, setPick] = useState(0);
  const left = QUEUE.filter((q) => !done[q.id]);
  const shown = left.filter((q) => filter === 'All' || FILTER_OF[q.kind] === filter);
  const item = QUEUE.find((q) => q.id === open);
  const finish = (q: Item, word: string) => {
    setDone((d) => ({ ...d, [q.id]: word }));
    const next = left.find((x) => x.id !== q.id);
    if (next) setOpen(next.id);
  };
  return (
    <div className={`d-app${mobileOpen ? ' open' : ''}`}>
      <style>{css}</style>
      <nav className="d-rail" aria-label="Desk">
        <span className="d-logo" aria-hidden="true">
          H
        </span>
        <a className="d-nav" href="/__variants?s=desk" aria-current="page">
          <I>{ICON.needs}</I>
          Needs you
          {left.length > 0 && <i>{left.length}</i>}
        </a>
        <a className="d-nav" href="/__variants?s=desk">
          <I>{ICON.brief}</I>
          Brief
        </a>
        <a className="d-nav" href="/__variants?s=desk">
          <I>{ICON.jobs}</I>
          Jobs
        </a>
        <a className="d-nav" href="/__variants?s=desk">
          <I>{ICON.people}</I>
          Handymen
        </a>
        <a className="d-nav" href="/__variants?s=desk">
          <I>{ICON.money}</I>
          Money
        </a>
      </nav>

      <section className="d-queue" aria-label="Needs you">
        <div className="d-head">
          <h1>Needs you</h1>
          <p>
            <b>{left.length} waiting</b> · most urgent first · 8 jobs running fine
          </p>
        </div>
        <div className="d-filters" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f} className="d-filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <div className="d-list">
          {shown.map((q) => (
            <button
              key={q.id}
              className="d-item"
              aria-current={q.id === open}
              onClick={() => {
                setOpen(q.id);
                setMobileOpen(true);
              }}
            >
              <span className={`d-kind ${q.tone}`}>
                <I>{ICON[q.icon]}</I>
              </span>
              <span className="d-imain">
                <span className="d-itop">
                  <span className="d-ilabel">{q.label}</span>
                  {q.isNew && <span className="d-new">NEW</span>}
                  <span className={`d-iwait${q.late ? ' late' : ''}`}>{q.wait}</span>
                </span>
                <span className="d-ititle">{q.title}</span>
                <span className="d-isub">{q.sub}</span>
              </span>
            </button>
          ))}
          {shown.length === 0 && <p style={{ padding: 16, color: 'var(--slate-400)' }}>Nothing here.</p>}
        </div>
      </section>

      <section className="d-detail" aria-label="The item">
        {item && !done[item.id] ? (
          <>
            <div className="d-dtop">
              <button className="d-back" aria-label="Back to the list" onClick={() => setMobileOpen(false)}>
                <I>{ICON.back}</I>
              </button>
              <span className={`d-kind ${item.tone}`}>
                <I>{ICON[item.icon]}</I>
              </span>
              <div>
                <h2>{item.title}</h2>
                <span>
                  {item.label} · {item.sub}
                </span>
              </div>
              <span className="d-icons">
                <button className="d-ic" aria-label="Message the customer">
                  <I>{ICON.chat}</I>
                </button>
                <button className="d-ic" aria-label="Call the customer">
                  <I>{ICON.call}</I>
                </button>
              </span>
            </div>
            <div className="d-body">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="d-card">
                  <h3>What happened</h3>
                  <p className="d-why" style={{ margin: 0 }}>
                    {item.why}
                    <small>{item.whySmall}</small>
                  </p>
                  <dl className="d-facts" style={{ margin: 0 }}>
                    {item.facts.map(([k, v]) => (
                      <Fact key={k} k={k} v={v} />
                    ))}
                  </dl>
                  {item.photos && (
                    <div className="d-photos">
                      {item.photos.map((p, i) => (
                        <img key={i} src={p} alt={`Photo ${i + 1}`} />
                      ))}
                    </div>
                  )}
                </div>
                {item.panel === 'reassign' && (
                  <div className="d-card">
                    <h3>Who can take it</h3>
                    <div className="d-picks" role="radiogroup" aria-label="Handyman">
                      {HANDYMEN.map((h, i) => (
                        <button
                          key={h.name}
                          className="d-pick"
                          role="radio"
                          aria-checked={pick === i}
                          onClick={() => setPick(i)}
                        >
                          <Avatar initials={h.initials} size={36} />
                          <span>
                            <b>{h.name}</b>
                            <small>{h.note}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {item.panel === 'times' && (
                  <div className="d-card">
                    <h3>The time</h3>
                    <div className="d-times">
                      <div>
                        <b>3h</b>
                        <span>Drafted</span>
                      </div>
                      <div>
                        <b>3½h</b>
                        <span>His limit</span>
                      </div>
                      <div className="ask">
                        <b>4h</b>
                        <span>He asks</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div className="d-card">
                <h3>Conversation and events</h3>
                <div className="d-thread">
                  {item.timeline.map((x, i) =>
                    isMsg(x) ? (
                      <p key={i} className={`d-msg ${x.dir}${x.held ? ' held' : ''}`}>
                        {x.text}
                        {x.note && <small>{x.note}</small>}
                      </p>
                    ) : (
                      <span key={i} className={`d-ev${x.tone ? ` ${x.tone}` : ''}`}>
                        {x.icon && <I>{ICON[x.icon]}</I>}
                        {x.text}
                      </span>
                    ),
                  )}
                </div>
              </div>
            </div>
            <div className="d-actbar">
              <button
                className="d-act"
                onClick={() =>
                  finish(item, item.panel === 'reassign' ? `Offered to ${HANDYMEN[pick]!.name}` : item.action)
                }
              >
                {item.panel === 'reassign' ? `Offer to ${HANDYMEN[pick]!.name.split(' ')[0]}` : item.action}
              </button>
              {item.secondary.map((s) => (
                <button key={s} className="d-sec" onClick={() => finish(item, s)}>
                  {s}
                </button>
              ))}
              {item.hint && <span className="d-hint">{item.hint}</span>}
            </div>
          </>
        ) : (
          <div className="d-done" role="status">
            <span>
              <I>{ICON.tick}</I>
            </span>
            <b style={{ fontSize: 18, color: 'var(--white)' }}>{item ? done[item.id] : 'All clear'}</b>
            {left.length === 0 ? 'Nothing needs you.' : 'Pick the next one from the list.'}
          </div>
        )}
      </section>
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}
