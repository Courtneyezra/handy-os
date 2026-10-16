/**
 * Preview only, at /__variants?s=quote: layouts for the handyman's price and scope check, after he
 * accepts. Invented data; pay moves by a stand-in rate per step so the layouts can be felt, the real
 * screen asks the engine (handymanQuotePreview). Not shipped.
 */
import { Avatar, Button, Wordmark } from '@handy-os/ui';
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import mouldPhoto from './media/mould-on-grout.jpg';
import groutPan from './media/grout-pan.mp4';
import { AutoVideo, sizeWords, workWords } from './OfferVariants';
import holePhoto from './media/hole-in-wall.png';
import tapTall from './media/tap-tall.jpg';
import tapWide from './media/tap-wide.jpg';

interface Line {
  key: string;
  title: string;
  ai: number;
  step: number;
  minutes: number;
  materials: { name: string; qty: number }[];
  included: string[];
  steps: string[];
  assumptions: string[];
  excluded: string[];
  /** The drafted job this line was redrafted from, when he said it was the wrong fix. */
  redraftedFrom?: string;
  /** Real finished jobs of this kind behind the typical time; null until there are enough. */
  peers: number | null;
}

const START: Line[] = [
  {
    key: 'tap',
    title: 'Fix the dripping kitchen tap',
    ai: 60,
    step: 15,
    minutes: 60,
    materials: [{ name: '35mm ceramic tap cartridge', qty: 1 }],
    included: ['Isolate water and swap the cartridge', 'Test for leaks'],
    steps: [
      'Isolate the water under the sink',
      'Take off the handle and old cartridge',
      'Fit the new 35mm cartridge',
      'Water back on, test for leaks',
    ],
    assumptions: ['Isolation valve under the sink works', 'Takes a standard 35mm cartridge'],
    excluded: ['A new tap'],
    peers: 34,
  },
  {
    key: 'wall',
    title: 'Patch hallway wall hole',
    ai: 90,
    step: 15,
    minutes: 90,
    materials: [{ name: 'Plasterboard patch kit', qty: 1 }],
    included: ['Cut back, patch and fill', 'Sand ready for paint'],
    steps: [
      'Cut back to sound board',
      'Fit a backing batten and patch',
      'Tape, fill and let it set',
      'Sand smooth, ready for paint',
      'Prime the patch',
      'Clear up and hoover',
    ],
    assumptions: ['No pipes or cables behind it', 'No bigger than a fist', 'Plasterboard, not lath'],
    excluded: ['Painting'],
    peers: null,
  },
  {
    key: 'fan',
    title: 'Quieten the bathroom extractor fan',
    ai: 45,
    step: 15,
    minutes: 45,
    materials: [],
    included: ['Clean the fan and its grille, check it runs freely'],
    steps: [
      'Power off at the isolator',
      'Take off the grille',
      'Clean the impeller and vent',
      'Refit and test',
    ],
    assumptions: ['A standard 100mm fan with an isolator', 'No wiring change needed'],
    excluded: ['Rewiring or moving the fan'],
    peers: null,
  },
];
interface Media {
  src: string;
  alt: string;
  clip?: string;
  length?: string;
}
/** The customer's photos and video for each line: a line may have several. */
/** Why each line exists: the customer's own words and what the line was built from. Invented. */
/** The whole conversation, redacted until the job is booked. Invented. */
type Msg = { who: 'customer' | 'desk'; text: string };
const THREAD: Msg[] = [
  {
    who: 'customer',
    text: 'Hi, can you help with a few jobs? The kitchen tap has been dripping from the base for about a week, even when it is off.',
  },
  { who: 'desk', text: 'Yes, we can help. Could you send a photo of the tap and one under the sink?' },
  { who: 'customer', text: 'Here you go. There is a little valve under there too.' },
  {
    who: 'customer',
    text: 'Also, someone put a door handle through the hallway wall, about the size of a fist.',
  },
  { who: 'desk', text: 'Thanks. Do you want it painted too, or just made good?' },
  {
    who: 'customer',
    text: 'Just patched please, I will paint it. Oh and the bathroom fan is really noisy, not sure if that is something you do?',
  },
  { who: 'desk', text: 'We can look at that too. Which area are you in?' },
  { who: 'customer', text: '[Address hidden until the job is booked]' },
];
/**
 * What happened on the job, shown in the conversation as small centred rows between the messages.
 * Read from the event record (ids and state only), never stored twice. `after` is the message it
 * follows; `stage` is the first stage it has happened by.
 */
const STAGE_ORDER = ['quote', 'booked', 'day', 'after'] as const;
const EVENT_ICONS: Record<string, ReactNode> = {
  photo: (
    <>
      <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  hand: (
    <path d="M7 11V6a1.5 1.5 0 0 1 3 0v4M10 10V4.5a1.5 1.5 0 0 1 3 0V10M13 10V5.5a1.5 1.5 0 0 1 3 0V12M16 11a1.5 1.5 0 0 1 3 0v3a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2.5-4a1.5 1.5 0 0 1 2.5-1.5L7 14" />
  ),
  quote: <path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7" />,
  call: (
    <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
  ),
  tick: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  cal: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </>
  ),
  pound: <path d="M16 6.5A4 4 0 0 0 9 9v9M7 13h7M6 18h12" />,
};
const THREAD_EVENTS: {
  after: number;
  stage: (typeof STAGE_ORDER)[number];
  icon: keyof typeof EVENT_ICONS;
  text: string;
  tone?: 'good' | 'warn';
}[] = [
  { after: 2, stage: 'quote', icon: 'photo', text: '3 photos and a video received' },
  { after: 7, stage: 'quote', icon: 'hand', text: 'Handed to Sam · the AI stops here' },
  { after: 7, stage: 'booked', icon: 'call', text: 'Call · 4 min · through the Handy number' },
  { after: 7, stage: 'booked', icon: 'quote', text: 'Quote sent · 2 lines' },
  { after: 7, stage: 'booked', icon: 'tick', text: 'Quote accepted · deposit paid', tone: 'good' },
  { after: 7, stage: 'booked', icon: 'cal', text: 'Booked · Thursday morning', tone: 'good' },
  { after: 7, stage: 'day', icon: 'call', text: 'Missed call from Alex', tone: 'warn' },
  { after: 7, stage: 'after', icon: 'pound', text: 'Paid in full', tone: 'good' },
];
/** What the customer asked for, read from the whole thread, and the line that covers each. */
const ASKS: { text: string; line: string | null; msg: number }[] = [
  { text: 'Fix the dripping kitchen tap', line: 'tap', msg: 0 },
  { text: 'Patch the hole in the hallway wall', line: 'wall', msg: 3 },
  { text: 'The bathroom fan is really noisy', line: 'fan', msg: 5 },
];
const WHY: Record<
  string,
  {
    said: string;
    when: string;
    from: string[];
    reasoning: string;
    thread: { who: 'customer' | 'desk'; text: string }[];
    msgs?: number[];
  }
> = {
  tap: {
    said: 'The kitchen tap has been dripping from the base for about a week, even when it is off.',
    when: 'Their WhatsApp, Mon 5 Oct',
    msgs: [0, 1, 2],
    from: ['Their message', '3 photos', '1 video'],
    reasoning:
      'A drip from the base when off usually means a worn cartridge. The photos show a single-lever mixer, so a 35mm cartridge swap.',
    thread: [
      {
        who: 'customer',
        text: 'Hi, can you help with a few jobs? The kitchen tap has been dripping from the base for about a week, even when it is off.',
      },
      { who: 'desk', text: 'Yes, we can help. Could you send a photo of the tap and one under the sink?' },
      { who: 'customer', text: 'Here you go. There is a little valve under there too.' },
    ],
  },
  wall: {
    said: 'Someone put a door handle through the hallway wall, about the size of a fist.',
    when: 'Their WhatsApp, Mon 5 Oct',
    msgs: [3, 4, 5],
    from: ['Their message', '1 photo'],
    reasoning:
      'A fist-sized hole in plasterboard is a patch, fill and sand. They did not ask for painting, so it is not included.',
    thread: [
      {
        who: 'customer',
        text: 'Also, someone put a door handle through the hallway wall, about the size of a fist.',
      },
      { who: 'desk', text: 'Thanks. Do you want it painted too, or just made good?' },
      { who: 'customer', text: 'Just patched please, I will paint it.' },
    ],
  },
};
const MEDIA: Record<string, Media[]> = {
  tap: [
    { src: tapPhoto, alt: 'The tap, dripping at the base' },
    { src: mouldPhoto, alt: 'Video under the sink, 6 seconds', clip: groutPan, length: '0:06' },
    { src: mouldPhoto, alt: 'The isolation valve' },
    { src: tapPhoto, alt: 'The tap from the side' },
  ],
  wall: [{ src: holePhoto, alt: 'The hole in the hallway wall' }],
  // Alex mentioned the fan but sent no photo of it.
  fan: [],
};
const BASE = 6250; // 2h 30m at a £200, 8-hour day
const QUICK: Record<string, string[]> = {
  tap: ['PTFE tape, 12m roll', 'Tap washers, pack of 10', 'Flexible tap connector'],
  wall: ['Easy-sand filler, 1kg', 'Jointing tape, 20m', 'Plasterboard screws, 100'],
};
/** What each material is paid back at: the list cost, never the customer's marked-up price. */
const COST: Record<string, number> = {
  'Standard kitchen mixer tap': 6500,
  'Extractor fan, 100mm, with timer': 3200,
  'Silicone sealant': 600,
  'Plasterboard sheet, 12.5mm': 1200,
  '35mm ceramic tap cartridge': 1250,
  'Plasterboard patch kit': 895,
  'PTFE tape, 12m roll': 150,
  'Tap washers, pack of 10': 320,
  'Flexible tap connector': 675,
  'Easy-sand filler, 1kg': 540,
  'Jointing tape, 20m': 280,
  'Plasterboard screws, 100': 450,
};
const pence = (p: number) => `£${(p / 100).toFixed(2)}`;
const materialsOf = (lines: Line[]) =>
  lines.reduce((sum, l) => sum + l.materials.reduce((t, m) => t + (COST[m.name] ?? 0) * m.qty, 0), 0);
const CATALOGUE = ['Fit a door handle', 'Bleed radiators', 'Seal round a bath', 'Hang a mirror'];

const label = (m: number) =>
  m % 60 ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)}h ` : ''}${m % 60}m` : `${m / 60}h`;
const pounds = (p: number) => `£${Math.round(p / 100)}`;
const stepsOff = (l: Line) => (l.minutes - l.ai) / l.step;
const toBen = (l: Line) => Math.abs(stepsOff(l)) > 1;

function usePay(lines: Line[]) {
  // Stand-in for the engine: his time at a £200, 8-hour day rate.
  const target = Math.round((lines.reduce((sum, l) => sum + l.minutes, 0) * 20000) / 480);
  const [shown, setShown] = useState(target);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setBusy(true);
    const t = setTimeout(() => {
      setShown(target);
      setBusy(false);
    }, 300);
    return () => clearTimeout(t);
  }, [target]);
  return { pay: shown, busy, delta: shown - BASE };
}

const css = `
.q-page{display:flex;flex-direction:column;gap:20px;padding:16px;background:var(--slate-100);min-height:100vh}
.q-grid{display:flex;gap:24px;align-items:flex-start;transform-origin:top left}
.q-col{display:flex;flex-direction:column;gap:8px;width:360px}
.q-col h2{font-size:15px;margin:0}.q-col p.q-why{font-size:12px;color:var(--slate-600);margin:0}
.q-phone{position:relative;width:360px;height:740px;border-radius:32px;overflow:hidden;border:6px solid var(--slate-900);display:flex;flex-direction:column;background:var(--slate-900);color:var(--white)}
.q-full{width:100%;height:100dvh;border:0;border-radius:0}
.q-head{padding:16px 18px 12px;display:flex;flex-direction:column;gap:4px;border-bottom:1px solid var(--slate-800)}
.q-ey{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--amber-400)}
.q-pay{font-size:52px;font-weight:800;line-height:1;color:var(--amber-400)}
.q-delta{font-size:13px;font-weight:700;padding:2px 10px;border-radius:var(--radius-pill);background:var(--slate-800)}
.q-body{flex:1;overflow:auto;padding:14px 18px;display:flex;flex-direction:column;gap:12px}
.q-line{background:var(--slate-800);border-radius:var(--radius-inset);padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.q-line.ben{outline:2px solid var(--amber-400)}
.q-lt{font-size:16px;font-weight:700;margin:0}
.q-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.q-step{display:flex;align-items:center;gap:6px}
.q-step button{width:44px;height:44px;border-radius:50%;border:0;background:var(--slate-700);color:var(--white);font-size:22px;font-weight:700;cursor:pointer}
.q-step button:focus-visible,.q-link:focus-visible,.q-tap:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-step button[disabled]{opacity:.35;cursor:default}
.q-time{min-width:64px;text-align:center;font-size:18px;font-weight:800}
.q-ai{font-size:11px;color:var(--slate-400)}
.q-pill{display:inline-flex;align-items:center;min-height:26px;padding:2px 10px;border-radius:var(--radius-pill);font-size:12px;font-weight:700;background:var(--slate-700);color:var(--white)}
.q-pill.ben{background:var(--amber-100);color:var(--amber-800)}
.q-mats{display:flex;flex-wrap:wrap;gap:6px}
.q-link{min-height:44px;background:none;border:0;color:var(--slate-300);font:inherit;font-size:14px;font-weight:600;text-decoration:underline;cursor:pointer;padding:0 4px}
.q-foot{padding:12px 18px 16px;display:flex;flex-direction:column;align-items:center;gap:2px;border-top:1px solid var(--slate-800)}
.q-foot .hs-btn{width:100%;min-height:58px;font-size:19px}
.q-tap{width:100%;text-align:left;background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer;min-height:44px}
.q-list{margin:0;padding-left:18px;font-size:14px;color:var(--slate-200);display:flex;flex-direction:column;gap:2px}
.q-paper{background:var(--white);color:var(--slate-900);border-radius:var(--radius-inset);padding:14px;display:flex;flex-direction:column;gap:12px}
.q-paper .q-lt{color:var(--navy)}
.q-paper .q-list{color:var(--slate-700)}
.q-paper .q-step button{background:var(--slate-100);color:var(--slate-900)}
.q-paper .q-pill{background:var(--slate-100);color:var(--slate-900)}
.q-paper .q-link{color:var(--slate-600)}
.q-paper .q-link:focus-visible,.q-paper .q-step button:focus-visible{outline-color:var(--navy)}
.q-sub{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--slate-500)}
.q-photo{width:100%;height:150px;object-fit:cover;border-radius:var(--radius-inset);flex:none}
.q-big{display:flex;flex-direction:column;align-items:center;gap:12px;padding:12px 0}
.q-big .q-step button{width:56px;height:56px;font-size:26px}
.q-big .q-time{font-size:30px;min-width:110px}
.q-paceicon{width:30px;height:30px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.q-link[disabled]{opacity:.35;cursor:default}
.q-paper .q-tap{min-height:44px}
.q-paper .q-tap:focus-visible{outline:3px solid var(--navy)}
.q-track.q-locked{overflow-x:hidden;scroll-snap-type:none}
.q-dragging{position:relative;z-index:3;cursor:grabbing}
.q-stamp{position:absolute;top:70px;z-index:5;padding:6px 14px;border-radius:10px;border:3px solid;font-size:22px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;pointer-events:none}
.q-stamp.ok{left:20px;color:#4ade80;border-color:#4ade80;transform:rotate(-12deg)}
.q-stamp.unsure{right:20px;color:var(--amber-400);border-color:var(--amber-400);transform:rotate(12deg)}
.q-strip.q-taps .q-strack{overflow-x:hidden;scroll-snap-type:none}
.q-strip.q-taps{height:clamp(170px,24dvh,340px)!important;width:auto;align-self:center;aspect-ratio:3/4;border-radius:16px}
.q-strip.q-taps .q-sdots{display:none}
.q-content > .q-tcard{flex:1 1 auto;min-height:300px}
.q-tcard{position:relative;border-radius:20px;overflow:hidden;background:var(--slate-800)}
.q-strip.q-taps.q-fill{position:absolute;inset:0;height:100%!important;width:100%;margin:0;aspect-ratio:auto;border-radius:0;align-self:auto}
.q-strip.q-fill .q-scount{display:none}
.q-tbin{position:absolute;top:14px;right:10px;z-index:4;background:rgba(15,23,42,.8)}
.q-tover{position:absolute;left:0;right:0;bottom:0;z-index:3;display:flex;flex-direction:column;gap:8px;padding:56px 14px 12px;background:linear-gradient(to top,rgba(15,23,42,.97) 0%,rgba(15,23,42,.9) 60%,rgba(15,23,42,0) 100%);pointer-events:none}
.q-tover button{pointer-events:auto}
.q-ttitle{margin:0;font-size:22px;font-weight:800;line-height:1.15;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-shadow:0 1px 6px rgba(0,0,0,.5)}
.q-tfix{align-self:stretch;display:flex;align-items:center;gap:6px;min-height:44px;padding:0 12px 0 14px;border:0;border-radius:999px;background:var(--white);color:var(--slate-900);font:inherit;font-size:14px;font-weight:800;cursor:pointer}
.q-tfix small{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:var(--amber-400)}
.q-tfix svg{margin-left:auto;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.q-tchecks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.q-tchecks button{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:4px 10px;border:0;border-radius:10px;background:rgba(30,41,59,.85);color:var(--white);font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer}
.q-tchecks button.none{background:rgba(251,191,36,.14);border:1px dashed var(--amber-400)}
.q-tchecks svg{width:16px;height:16px;flex:none;fill:none;stroke:var(--good-bg);stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.q-tchecks button.more{justify-content:center;min-height:32px;background:none;color:var(--slate-300);font-weight:700}
.q-tchecks button.none svg{stroke:var(--amber-400)}
.q-tfix:focus-visible,.q-tchecks button:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-tapzone{position:absolute;top:0;bottom:0;width:50%;z-index:1;border:0;padding:0;background:none;cursor:pointer}
.q-tapzone.left{left:0}.q-tapzone.right{right:0}
.q-tapzone:disabled{cursor:default}
.q-tapzone:focus-visible{outline:3px solid var(--amber-400);outline-offset:-3px}
.q-sbars{position:absolute;left:10px;right:10px;top:6px;z-index:2;display:flex;gap:4px;pointer-events:none}
.q-sbars i{flex:1;height:3px;border-radius:2px;background:rgba(255,255,255,.4)}
.q-sbars i.on{background:var(--white)}
.q-strip.q-taps .q-expand{top:14px}
.q-strip.q-taps .q-scount{top:14px}
.q-dotbtn{width:22px;height:44px;display:flex;align-items:center;justify-content:center;border:0;padding:0;background:none;cursor:pointer}
.q-dotbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:-4px;border-radius:8px}
.q-topbar-lean .q-dots{gap:0}
.q-roundbar{flex-direction:row;align-items:center;justify-content:center;gap:28px;padding-top:8px;padding-bottom:10px}
.q-round{display:flex;align-items:center;justify-content:center;border-radius:50%;cursor:pointer;background:var(--slate-800)}
.q-round svg{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}
.q-round.unsure{width:68px;height:68px;border:2px solid var(--amber-400);color:var(--amber-400)}
.q-round.unsure svg{width:32px;height:32px;stroke-width:2.6}
.q-round.undo{width:48px;height:48px;border:1px solid var(--slate-600);color:var(--slate-300)}
.q-round.undo svg{width:20px;height:20px;stroke-width:2}
.q-round.undo:disabled{opacity:.35;cursor:default}
.q-round.ok{width:80px;height:80px;border:0;background:var(--amber-400);color:var(--slate-900);box-shadow:0 6px 20px rgba(251,191,36,.25)}
.q-round.ok svg{width:38px;height:38px;stroke-width:3}
.q-round:focus-visible{outline:3px solid var(--white);outline-offset:3px}
.q-track{flex:1;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none}
.q-slide{flex:none;width:100%;box-sizing:border-box;min-width:0;scroll-snap-align:start;overflow-y:auto}
.q-mchip{display:inline-flex;align-items:center;gap:4px;background:var(--slate-700);border-radius:var(--radius-pill);padding:0 2px;font-size:13px}
.q-mchip span{padding:0 4px}
.q-mchip button{width:44px;height:44px;border:0;background:none;color:var(--white);font-size:20px;font-weight:700;cursor:pointer;border-radius:50%}
.q-mchip button:focus-visible,.q-qbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:-2px}
.q-quick{display:flex;flex-direction:column;gap:6px;background:var(--slate-800);border-radius:var(--radius-inset);padding:8px}
.q-qbtn{min-height:44px;text-align:left;border:0;border-radius:10px;background:var(--slate-700);color:var(--white);font:inherit;font-size:14px;font-weight:600;padding:0 12px;cursor:pointer}
.q-more{align-self:flex-start;min-height:44px;padding:0 16px;border-radius:var(--radius-pill);border:1px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.q-more:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-pill.ask{background:var(--slate-100);color:var(--slate-900)}
.q-reply{display:flex;flex-direction:column;gap:6px;border-left:3px solid var(--amber-400);padding-left:10px}
.q-sheet{position:absolute;left:0;right:0;bottom:0;z-index:5;background:var(--slate-800);border-radius:20px 20px 0 0;padding:16px 18px 20px;display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--slate-600)}
.q-scope{display:flex;flex-direction:column;gap:6px}
.q-steps{list-style:none;margin:0;padding:0;font-size:14px;color:var(--slate-200);display:flex;flex-direction:column;gap:6px}
.q-steps li{position:relative;display:flex;align-items:center;gap:10px}
.q-steps li{--from:color-mix(in oklab, var(--good) var(--t), var(--amber-400));--to:color-mix(in oklab, var(--good) var(--t2), var(--amber-400))}
.q-steps li:not(:last-child)::after{content:'';position:absolute;left:6px;top:50%;height:calc(100% + 6px);width:2px;background:linear-gradient(var(--from), var(--to))}
.q-sicon{position:relative;z-index:1;flex:none;width:14px;height:14px;border-radius:50%;background:var(--from)}
.q-assume{list-style:disc;color:var(--slate-300)}
.q-paybar{width:100%;display:flex;align-items:center;gap:8px;padding:0 4px 8px;font-size:14px;color:var(--slate-300)}
.q-paybar b{font-size:22px;color:var(--amber-400)}
.q-mosaic{display:grid;gap:4px;height:180px;border-radius:var(--radius-inset);overflow:hidden;flex:none}
.q-m1{grid-template-columns:1fr}
.q-m2{grid-template-columns:1fr 1fr}
.q-m3{grid-template-columns:2fr 1fr;grid-template-rows:1fr 1fr}
.q-m3 .lead{grid-row:1 / 3}
.q-tile{position:relative;overflow:hidden;background:var(--slate-800)}
.q-tile img,.q-tile video{width:100%;height:100%;object-fit:cover;display:block}
.q-tileopen{position:absolute;inset:0;width:100%;height:100%;border:0;padding:0;background:none;cursor:zoom-in}
.q-tileopen:focus-visible{outline:3px solid var(--amber-400);outline-offset:-3px}
.q-len{position:absolute;left:8px;bottom:8px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:var(--radius-pill);background:var(--slate-900);color:var(--white);pointer-events:none}
.q-more-n{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:800;background:var(--slate-900);opacity:.8;color:var(--white);pointer-events:none}
.v-vidbtn{position:absolute;right:8px;bottom:8px;z-index:2;min-width:64px;min-height:44px;padding:0 12px;border-radius:var(--radius-pill);border:0;background:var(--slate-900);color:var(--white);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.v-vidbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-viewer{position:absolute;inset:0;z-index:8;background:var(--slate-900);display:flex;flex-direction:column}
.q-vtrack{flex:1;display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none}
.q-vslide{flex:none;width:100%;scroll-snap-align:start;display:flex;align-items:center;justify-content:center}
.q-vslide img,.q-vslide video{max-width:100%;max-height:100%;object-fit:contain}
.q-cost{font-style:normal;font-weight:700;color:var(--amber-400);margin-left:8px}
.q-qbtn{display:flex;align-items:center;justify-content:space-between;gap:8px}
.q-matsum{font-size:13px;color:var(--slate-300)}
.q-paybar{flex-wrap:wrap}
.q-popular{font-size:13px;font-weight:800;color:var(--white)}
.q-split{flex-direction:row;align-items:stretch;gap:10px}
.q-split .hs-btn{flex:2;width:auto;min-height:64px;font-size:20px}
.q-unsure{flex:1;min-width:0;white-space:nowrap;min-height:64px;display:flex;align-items:center;justify-content:center;gap:6px;padding:0 10px;border-radius:var(--radius-pill);border:2px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:15px;font-weight:700;cursor:pointer}
.q-unsure:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-q{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;background:var(--slate-700);font-size:16px;font-weight:800}
.q-tick{margin-right:8px;font-weight:800}
.q-frame{display:flex;flex-direction:column;overflow:hidden}
.q-content{flex:1;min-height:0;overflow-y:auto;padding:14px 18px;display:flex;flex-direction:column;gap:12px}
.q-content > *{flex:none}
.q-pinned .q-ai{height:18px;line-height:18px;white-space:nowrap}
.q-pinned .q-step button{width:52px;height:52px;font-size:24px}
.q-pinned .q-time{font-size:22px;width:150px;min-width:150px;line-height:1.1;white-space:nowrap}
.q-pinned .q-ai{width:150px}
.q-aboutsm{display:block;font-size:12px;font-weight:700;color:var(--slate-400);letter-spacing:.04em}
.q-pinned .q-ai{overflow:hidden;text-overflow:ellipsis}
.q-pinned{flex:none;display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 18px 8px;border-top:1px solid var(--slate-800)}
.q-one{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:22px}
.q-empty{display:flex;align-items:center;justify-content:center;background:var(--slate-800);color:var(--slate-500);font-size:14px}
.q-empty svg{width:56px;height:56px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.q-emptyfill{position:absolute;inset:0;height:auto;border-radius:0;align-items:flex-start;padding-top:28%}
.q-matrow{width:100%;min-height:44px;display:flex;align-items:center;gap:10px;background:none;border:0;border-top:1px solid var(--slate-800);padding:6px 0 0;color:var(--white);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.q-matrow span:nth-child(2){flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--slate-200)}
.q-pen{flex:none;width:32px;height:32px;padding:6px;box-sizing:border-box;border-radius:50%;border:1px solid var(--slate-600);fill:none;stroke:var(--slate-300);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.q-matbar{width:100%;display:flex;align-items:center;gap:10px;padding-top:6px;border-top:1px solid var(--slate-800)}
.q-matbar > .q-sub{flex:none}
.q-matpills{flex:1;min-width:0;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x;overscroll-behavior-x:contain;padding:2px 24px 2px 0;-webkit-mask-image:linear-gradient(to right,#000 85%,transparent);mask-image:linear-gradient(to right,#000 85%,transparent)}
.q-matpill{flex:none;min-height:40px;display:flex;align-items:center;gap:4px;padding:0 12px;border-radius:999px;border:1px solid var(--slate-600);background:var(--slate-800);color:var(--slate-100,#f1f5f9);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
.q-matpill b{color:var(--amber-400)}
.q-matpill.add{flex:none;width:40px;padding:0;justify-content:center;border-style:dashed;color:var(--slate-300)}
.q-matpill.add svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round}
.q-matpill:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-matrow:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-dots i.unsure{background:var(--amber-100)}
.q-group{display:flex;flex-direction:column;gap:6px}
.q-ok{color:var(--slate-300)}
.q-warn{color:var(--amber-400)}
.q-none{font-size:13px;color:var(--slate-400)}
.q-gl{background:var(--slate-800);border-radius:var(--radius-inset);padding:10px 12px;display:flex;flex-direction:column;gap:4px;font-size:14px;font-weight:600}
.q-gl.q-row{flex-direction:row}
.q-gl:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-needs{font-size:13px;font-weight:400;color:var(--slate-300)}
.q-routes{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.q-routes legend{margin-bottom:8px}
.q-ricons{display:flex;gap:8px}
.q-ricon{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-600);background:none;color:var(--slate-300);cursor:pointer}
.q-ricon.on{background:var(--amber-400);border-color:var(--amber-400);color:var(--slate-900)}
.q-ricon svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
.q-ricon:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-route{display:flex;gap:10px;align-items:flex-start;min-height:44px;padding:10px 12px;border-radius:var(--radius-inset);border:2px solid var(--slate-700);cursor:pointer}
.q-route.on{border-color:var(--amber-400)}
.q-route input,.q-check input{width:20px;height:20px;margin:2px 0 0;accent-color:var(--amber-400);flex:none}
.q-route b{display:block;font-size:15px}
.q-rsub{display:block;font-size:12px;color:var(--slate-400);font-weight:400}
.q-route:focus-within,.q-check:focus-within{outline:3px solid var(--amber-400);outline-offset:2px}
.q-bubble{background:var(--white);color:var(--slate-900);border-radius:16px 16px 16px 4px;padding:10px 12px;font-size:14px;line-height:1.4}
.q-check{display:flex;gap:10px;align-items:flex-start;min-height:44px;font-size:14px;font-weight:600;cursor:pointer}
.q-donebox{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:var(--radius-inset);background:var(--slate-800);font-size:14px}
.q-donebox span{color:var(--slate-300);font-size:13px}
.q-later{font-size:13px;color:var(--slate-400);align-self:flex-start;padding:0 4px 8px}
.q-needpick{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.q-npill{min-height:72px;padding:8px 2px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;border-radius:var(--radius-inset);border:2px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.q-npill svg{width:26px;height:26px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.q-npill.on{border-color:var(--amber-400);background:var(--slate-700)}
.q-npill:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-tpl{display:flex;flex-direction:column;gap:4px}
.q-var{background:var(--amber-100);color:var(--amber-800);border-radius:4px;padding:0 3px;font-weight:600}
.q-tbtn{display:block;margin-top:10px;padding-top:8px;border-top:1px solid var(--slate-200);text-align:center;font-weight:700;color:var(--navy)}
.q-tplid{font-size:11px;color:var(--slate-400)}
.q-tplid code{font-size:11px;color:var(--slate-300)}
.q-sum{display:flex;justify-content:space-between;gap:8px;padding:12px 14px;border-radius:var(--radius-inset);background:var(--slate-800);font-size:13px;color:var(--slate-300)}
.q-sum b{color:var(--white);font-size:15px}
.q-pline{display:flex;flex-direction:column;gap:2px;padding-bottom:8px;border-bottom:1px solid var(--slate-200)}
.q-paper .q-link{font-size:13px}
.q-shop{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--slate-200)}
.q-next{margin:0;padding-left:20px;list-style:decimal;display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--slate-300)}
.q-why{background:var(--slate-800);border-left:3px solid var(--amber-400);border-radius:0 var(--radius-inset) var(--radius-inset) 0}
.q-whyhead{display:flex;align-items:center;gap:10px;width:100%;text-align:left;background:none;border:0;padding:10px 12px;color:var(--white);font:inherit;cursor:pointer;min-height:44px}
.q-whytext{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.q-chev{flex:none;width:22px;height:22px;fill:none;stroke:var(--slate-300);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.q-why.open .q-chev{transform:rotate(180deg)}
.q-whybody{display:flex;flex-direction:column;gap:8px;padding:0 12px 12px}
.q-bin{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-600);background:none;color:var(--slate-300);cursor:pointer;flex:none}
.q-bin svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.q-bin:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-whyhead:focus-visible{outline:3px solid var(--amber-400);outline-offset:-3px}
.q-said{font-size:14px;line-height:1.4;color:var(--slate-100);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.q-from{font-size:12px;color:var(--slate-400)}
.q-thread{display:flex;flex-direction:column;gap:6px}
.q-msg{margin:0;max-width:85%;padding:8px 12px;border-radius:14px;font-size:14px;line-height:1.4}
.q-msg.customer{align-self:flex-start;background:var(--white);color:var(--slate-900);border-bottom-left-radius:4px}
.q-msg.desk{align-self:flex-end;background:var(--slate-700);color:var(--white);border-bottom-right-radius:4px}
.q-rsteps-h{margin-top:6px;color:var(--slate-500)}
.q-paper .q-rsteps{color:var(--slate-700);margin-bottom:8px}
.q-rassume{background:var(--amber-100);border-radius:10px;padding:8px 12px;margin-bottom:6px}
.q-rassume .q-sub{color:var(--amber-800)}
.q-rassume ul{margin:4px 0 0;padding-left:18px;list-style:disc;font-size:14px;color:var(--amber-800);display:flex;flex-direction:column;gap:2px}
.q-pagecount{justify-self:center;padding:3px 10px;border-radius:999px;background:var(--slate-800);font-size:12px;font-weight:800;color:var(--slate-200)}
.q-topbar-lean{grid-template-columns:1fr auto 1fr;gap:6px}
.q-who{font-size:13px;font-weight:700;color:var(--slate-300);white-space:nowrap}
.q-whorow{display:flex;align-items:center;gap:6px;min-width:0}
.q-me-btn{flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center;margin-left:-6px;border:0;padding:0;background:none;border-radius:50%;cursor:pointer}
.q-me-btn:focus-visible{outline:3px solid var(--amber-400);outline-offset:-2px}
.q-menu{display:flex;flex-direction:column;gap:6px}
.q-menu a{display:flex;align-items:center;gap:12px;min-height:56px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-900);color:var(--white);font-weight:700;font-size:16px;text-decoration:none}
.q-menu a small{display:block;font-size:12px;font-weight:500;color:var(--slate-400)}
.q-menu svg{flex:none;width:22px;height:22px;fill:none;stroke:var(--amber-400);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.q-menu a:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-topicons{display:flex;justify-content:flex-end;gap:2px}
.q-topicon{position:relative;width:44px;height:44px;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:none;color:var(--white);cursor:pointer}
.q-topicon svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
.q-topicon:focus-visible{outline:3px solid var(--amber-400);outline-offset:-2px}
.q-badge{position:absolute;top:9px;right:9px;width:9px;height:9px;border-radius:50%;background:var(--amber-400);box-shadow:0 0 0 2px var(--slate-900)}
.q-strip.q-tall{height:clamp(140px,21dvh,240px)}
.q-fixes{display:flex;flex-wrap:wrap;gap:6px}
.q-fixes button{flex:none;display:flex;align-items:center;gap:6px;min-height:44px;padding:0 14px;border-radius:var(--radius-pill);border:1px solid var(--slate-600);background:none;color:var(--slate-200);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.q-fixes button[aria-checked="true"]{background:var(--white);border-color:var(--white);color:var(--slate-900)}
.q-fixes small{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:var(--amber-400);color:var(--slate-900)}
.q-fixes button:focus-visible,.q-checks button:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-checks{display:flex;flex-direction:column;gap:4px}
.q-checks ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.q-checks button{width:100%;display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 10px;border-radius:var(--radius-inset);border:0;background:var(--slate-800);color:var(--white);font:inherit;font-size:14px;font-weight:600;text-align:left;cursor:pointer}
.q-checks svg{width:20px;height:20px;flex:none;fill:none;stroke:var(--good-bg);stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
.q-checks .q-check-none{background:none;border:1px dashed var(--amber-400)}
.q-checks .q-check-none svg{stroke:var(--amber-400)}
.q-checks button > span{flex:1}
.q-checks small{flex:none;font-size:11px;font-weight:800;padding:2px 8px;border-radius:var(--radius-pill);background:var(--amber-400);color:var(--slate-900)}
.q-row > .q-lt.q-one{flex:1;min-width:0;font-size:20px}
.q-saidbtn{position:absolute;left:8px;bottom:8px;z-index:2;min-height:44px;display:flex;align-items:center;gap:6px;padding:0 14px 0 12px;border:0;border-radius:var(--radius-pill);background:var(--slate-900);color:var(--white);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.q-saidbtn svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round}
.q-saidbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-stage{display:flex;gap:4px;padding-top:6px;border-top:1px dashed var(--slate-700)}
.q-stage button{flex:1;min-height:32px;border:1px solid var(--slate-700);border-radius:8px;background:none;color:var(--slate-400);font:inherit;font-size:11px;font-weight:600;cursor:pointer}
.q-stage button[aria-pressed="true"]{background:var(--slate-700);color:var(--white)}
.q-chips{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 4px;scrollbar-width:none}
.q-chip{flex:none;display:flex;align-items:center;gap:6px;min-height:44px;padding:0 16px;border:1px solid var(--slate-500);border-radius:var(--radius-pill);background:var(--slate-800);color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.q-chip.ready{border-color:var(--amber-400)}
.q-chip i{width:8px;height:8px;border-radius:50%;background:var(--amber-400)}
.q-chip:focus-visible,.q-pickrow button:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-tplsheet{position:absolute;left:0;right:0;bottom:0;z-index:6;display:flex;flex-direction:column;gap:10px;padding:16px 18px 20px;background:var(--slate-800);border-radius:20px 20px 0 0;border-top:1px solid var(--slate-600);box-shadow:0 -12px 32px rgba(0,0,0,.4)}
.q-picks{display:flex;flex-direction:column;gap:6px}
.q-pickrow{display:flex;gap:8px}
.q-pickrow button{flex:1;min-height:44px;border:1px solid var(--slate-500);border-radius:12px;background:none;color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.q-pickrow button[aria-checked="true"]{background:var(--amber-400);border-color:var(--amber-400);color:var(--slate-900)}
.q-treplies{display:flex;gap:6px;flex-wrap:wrap}
.q-treplies span{padding:6px 12px;border-radius:var(--radius-pill);background:var(--white);color:var(--navy);font-size:13px;font-weight:600}
.q-topbar{display:grid;grid-template-columns:44px 1fr 44px;align-items:center;padding:8px 12px 0}
.q-chatbtn,.q-askchat{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-600);background:none;color:var(--slate-300);cursor:pointer;flex:none}
.q-chatbtn svg,.q-askchat svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round}
.q-chatbtn:focus-visible,.q-askchat:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-full-sheet{top:0;border-radius:0;overflow:hidden}
.q-full-sheet > *{flex:none}
.q-full-sheet > .q-thread-all{flex:1 1 auto;min-height:0;overflow-y:auto;padding-bottom:12px}
.q-msg.hl{outline:3px solid var(--amber-400);outline-offset:2px}
.q-ask{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-800)}
.q-ask.miss{border:2px solid var(--amber-400)}
.q-askmark{flex:none;width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;background:var(--slate-700);color:var(--white)}
.q-ask.ok .q-askmark{background:var(--good-bg);color:var(--good)}
.q-ask.miss .q-askmark{background:var(--amber-400);color:var(--slate-900)}
.q-asktext{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;font-size:14px}
.q-asktext small{font-size:12px;color:var(--slate-400)}
.q-ask.miss .q-asktext small{color:var(--amber-400);font-weight:700}
.q-askact{display:flex;gap:12px}
.q-msg.dim{opacity:.55}
.q-disclose{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:48px;padding:0 14px;border-radius:var(--radius-inset);border:1px solid var(--slate-700);background:none;color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.q-disclose:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-ask.q-tap{width:100%;text-align:left;border:0;color:var(--white);font:inherit;cursor:pointer}
.q-cover{font-size:12px;color:var(--slate-400);padding-left:2px}
.q-day{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:var(--radius-inset);background:var(--slate-800)}
.q-dayline{font-size:20px;font-weight:800}
.q-strip{position:relative;height:180px;flex:none;border-radius:var(--radius-inset);overflow:hidden;background:var(--slate-800)}
.q-strack{display:flex;height:100%;overflow-x:auto;scroll-snap-type:x mandatory;overscroll-behavior-x:contain;scrollbar-width:none}
.q-sslide{position:relative;flex:none;width:100%;height:100%;scroll-snap-align:start}
.q-sslide img,.q-sslide video{position:relative;width:100%;height:100%;object-fit:contain;display:block}
.q-sslide .q-blur{position:absolute;inset:0;object-fit:cover;filter:blur(18px) brightness(.5);transform:scale(1.15)}
.q-scount{position:absolute;right:10px;top:10px;font-size:12px;font-weight:700;padding:2px 9px;border-radius:var(--radius-pill);background:var(--slate-900);color:var(--white)}
.q-sdots{position:absolute;left:0;right:0;bottom:10px;display:flex;justify-content:center;gap:5px;pointer-events:none}
.q-sdots i{width:7px;height:7px;border-radius:50%;background:var(--white);opacity:.45}
.q-sdots i.on{opacity:1}
.q-expand{position:absolute;left:8px;top:8px;z-index:2;width:44px;height:44px;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:var(--slate-900);color:var(--white);cursor:pointer}
.q-expand svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.q-expand:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-fullview{position:fixed;inset:0;z-index:20;background:var(--slate-900);display:flex;flex-direction:column;color:var(--white)}
.q-quotehead{display:flex;flex-direction:column;gap:2px;padding:4px 2px 8px}
.q-qline{display:flex;align-items:baseline;gap:8px}
.q-qabout{font-size:22px;font-weight:700;color:var(--amber-400)}
.q-qprice{font-size:56px;font-weight:800;line-height:1;color:var(--amber-400);letter-spacing:-1px}
.q-qwork{font-size:24px;font-weight:800;color:var(--white)}
.q-qmat{font-size:13px;color:var(--slate-400)}
.q-doc{padding:0;overflow:hidden;gap:0}
.q-doc > *{margin:0 14px}
.q-dochead{display:flex;align-items:center;justify-content:space-between;margin:0;padding:12px 14px;background:var(--navy);color:var(--white)}
.q-dochead .hs-logo-onlight{color:var(--white)}
.q-docref{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--amber-400)}
.q-me{display:flex;gap:12px;align-items:center;padding:14px 0 10px;border-bottom:1px solid var(--slate-200)}
.q-mewho{display:flex;flex-direction:column;gap:2px;color:var(--slate-900)}
.q-mewho b{font-size:17px}
.q-mewho > span{font-size:12px;color:var(--slate-500)}
.q-mechips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.q-mechips span{font-size:11px;font-weight:700;padding:2px 8px;border-radius:var(--radius-pill);background:var(--slate-100);color:var(--navy)}
.q-docfor{display:block;font-size:13px;color:var(--slate-500);padding:10px 0 4px}
.q-doc .q-pline{padding:8px 0}
.q-doctotal{display:flex;justify-content:space-between;align-items:center;margin:8px 0 0;padding:12px 14px;background:var(--slate-100);font-weight:800;color:var(--navy)}
.q-docprice{font-size:13px;font-weight:600;color:var(--slate-500)}
.q-docearn{display:flex;flex-direction:column;gap:10px;margin:8px 14px 16px;padding:14px;border-radius:var(--radius-inset);background:var(--slate-50,#f8fafc);border:1px solid var(--slate-200);color:var(--navy)}
.q-earnlabel{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--slate-500)}
.q-earnrow{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
.q-earnwhat{display:flex;flex-direction:column;gap:2px}
.q-earnwhat b{font-size:17px}
.q-earnwhat span{font-size:14px;color:var(--slate-600)}
.q-docearn .q-qline{gap:6px}
.q-docearn .q-qabout{font-size:16px;color:var(--amber-700)}
.q-docearn .q-qprice{font-size:40px;color:var(--navy)}
.q-earnsub{font-size:14px;color:var(--slate-600);padding-top:8px;border-top:1px dashed var(--slate-300)}
.q-earnsub span:last-child{font-weight:700;color:var(--navy)}
.q-scale{display:flex;flex-direction:column;gap:6px;padding-top:10px;border-top:1px solid var(--slate-200);font-size:14px}
.q-scaletag{font-size:12px;font-weight:700;padding:2px 10px;border-radius:var(--radius-pill);background:var(--slate-100);color:var(--slate-700)}
.q-scaletag.up{background:var(--good-bg);color:var(--good)}
.q-scaletag.down{background:var(--amber-100);color:var(--amber-800)}
.q-scalebar{position:relative;height:8px;margin:8px 0 2px;border-radius:999px;background:linear-gradient(90deg,var(--slate-200),var(--slate-300))}
.q-scaleavg{position:absolute;top:-4px;width:2px;height:16px;margin-left:-1px;background:var(--slate-500)}
.q-scaleyou{position:absolute;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:var(--amber-400);border:3px solid var(--navy)}
.q-scalelabels{position:relative;display:flex;justify-content:space-between;font-size:11px;color:var(--slate-500);height:16px}
.q-scalelabels span:nth-child(2){position:absolute;transform:translateX(-50%);white-space:nowrap}
.q-fullquote{padding:0;gap:0;background:var(--white)}
.q-fullquote .q-doc{border-radius:0;flex:1}
.q-fullquote > .q-group{padding:10px 12px;background:var(--slate-900)}
.q-docfor{display:flex!important;align-items:center;justify-content:space-between;gap:8px}
.q-contact{display:flex;gap:6px}
.q-cbtn{width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-300);background:none;color:var(--navy);cursor:pointer}
.q-cbtn svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}
.q-cbtn:focus-visible{outline:3px solid var(--navy);outline-offset:2px}
.q-compose{display:flex;gap:8px;align-items:center;margin-top:auto;padding-top:8px}
.q-sendbtn{flex:none;width:44px;height:44px;border-radius:50%;border:0;background:var(--amber-400);color:var(--slate-900);display:flex;align-items:center;justify-content:center;cursor:pointer}
.q-sendbtn svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round}
.q-sendbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-event{align-self:center;display:flex;align-items:center;gap:6px;margin:4px 0;padding:5px 12px;border-radius:var(--radius-pill);background:var(--slate-900);border:1px solid var(--slate-700);color:var(--slate-300);font-size:12px;font-weight:600}
.q-event svg{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.q-event.good{color:var(--good-bg)}
.q-event.warn{color:var(--amber-400)}
.q-guarantee{display:flex;align-items:center;gap:6px;padding-left:2px;font-size:12px;font-weight:700;color:var(--good-bg)}
.q-guarantee svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.q-sent{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;background:var(--slate-900);animation:q-sentbg .35s ease-out both}
.q-sentdoc{width:96px;height:96px;border-radius:50%;background:var(--amber-400);color:var(--slate-900);display:flex;align-items:center;justify-content:center;animation:q-pop .4s .1s cubic-bezier(.2,1.4,.4,1) both}
.q-sentdoc{position:relative}
.q-senttick{position:absolute;inset:0;margin:auto;stroke-dasharray:60;stroke-dashoffset:60;animation:q-draw .35s 1.45s ease-out forwards!important}
@keyframes q-draw{to{stroke-dashoffset:0}}
.q-sentdoc svg{width:52px;height:52px;fill:none;stroke:currentColor;stroke-width:4;stroke-linejoin:round;stroke-linecap:round;animation:q-fly .9s .6s ease-in both}
.q-senth{font-size:26px;font-weight:800;animation:q-up .4s .45s ease-out both}
.q-sents{max-width:280px;font-size:15px;color:var(--slate-300);animation:q-up .4s .55s ease-out both}
.q-sentback{margin-top:10px;min-height:52px;padding:0 24px;border-radius:999px;border:1px solid var(--slate-500);background:none;color:var(--white);font:inherit;font-size:16px;font-weight:700;cursor:pointer;animation:q-up .4s .7s ease-out both}
.q-sentback:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
@keyframes q-sentbg{from{opacity:0}to{opacity:1}}
@keyframes q-pop{from{transform:scale(.4);opacity:0}to{transform:none;opacity:1}}
@keyframes q-fly{0%{transform:none}35%{transform:translate(-4px,4px)}100%{transform:translate(70px,-70px) rotate(8deg);opacity:0}}
@keyframes q-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.q-sent,.q-sent *{animation:none!important}}
.q-xbtn{flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:var(--slate-700);color:var(--white);cursor:pointer}
.q-xbtn svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round}
.q-xbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-window{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--amber-400);padding-top:8px}
.q-window i{width:8px;height:8px;border-radius:50%;background:currentColor;flex:none}
.q-held{opacity:.6;border:1px dashed var(--slate-400)}
.q-nudge{background:var(--slate-800);border:1px solid var(--slate-600)}
.q-demo{align-self:center;font-size:12px}
.q-via{display:block;font-size:11px;opacity:.7;margin-top:4px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.q-dots{display:flex;gap:6px;justify-content:center}
.q-dots i{width:8px;height:8px;border-radius:50%;background:var(--slate-600)}.q-dots i.on{background:var(--amber-400)}
`;

/** Hours in quarters, the way he would say it: ¾ hour, 1 hour, 1¼ hours. */
const QUARTER = ['', '¼', '½', '¾'];
function quarterHours(minutes: number): string {
  const q = Math.round(minutes / 15);
  const whole = Math.floor(q / 4);
  const part = QUARTER[q % 4]!;
  if (whole === 0) return `${part} hour`;
  if (whole === 1 && !part) return '1 hour';
  return `${whole}${part} hours`;
}

function Stepper({ line, set }: { line: Line; set: (m: number) => void }) {
  return (
    <div className="q-step">
      <button
        aria-label={`Less time on ${line.title}`}
        disabled={line.minutes - line.step <= 0}
        onClick={() => set(line.minutes - line.step)}
      >
        <svg className="q-paceicon" viewBox="0 0 24 24" aria-hidden="true">
          <Rabbit />
        </svg>
      </button>
      <div>
        {line.minutes >= 240 ? (
          <div
            className="q-time"
            aria-live="polite"
            aria-label={`${sizeWords(line.minutes)}, ${quarterHours(line.minutes)}`}
          >
            <span className="q-aboutsm">{quarterHours(line.minutes)}</span>
            {sizeWords(line.minutes)}
          </div>
        ) : (
          <div className="q-time" aria-live="polite" aria-label={`About ${quarterHours(line.minutes)}`}>
            <span className="q-aboutsm">About</span>
            {quarterHours(line.minutes)}
          </div>
        )}
      </div>
      <button aria-label={`More time on ${line.title}`} onClick={() => set(line.minutes + line.step)}>
        <svg className="q-paceicon" viewBox="0 0 24 24" aria-hidden="true">
          <Tortoise />
        </svg>
      </button>
    </div>
  );
}

function BenPill({ line }: { line: Line }) {
  return toBen(line) ? <span className="q-pill ben">Goes to Ben</span> : null;
}

function Head({ pay, busy, delta, job }: { pay: number; busy: boolean; delta: number; job: string }) {
  return (
    <div className="q-head">
      <span className="q-ey">Price and scope</span>
      <div className="q-row">
        <div className="q-pay" aria-live="polite">
          {pounds(pay)}
        </div>
        {delta !== 0 && (
          <span className="q-delta">
            {delta > 0 ? '+' : '−'}
            {pounds(Math.abs(delta))} {busy ? '…' : ''}
          </span>
        )}
      </div>
      <span style={{ fontSize: 14, color: 'var(--slate-300)' }}>{job} · your pay</span>
    </div>
  );
}

function Foot({ lines, pay, onSend }: { lines: Line[]; pay?: ReactNode; onSend?: (toBen: boolean) => void }) {
  const ben = lines.some(toBen);
  return (
    <div className="q-foot q-split">
      {pay}
      <Button variant="amber" size="lg" onClick={() => onSend?.(ben)}>
        {ben ? 'Send to Ben first' : 'Send quote'}
      </Button>
    </div>
  );
}

function useLines() {
  const [lines, setLines] = useState(START);
  const setMinutes = (key: string, minutes: number) =>
    setLines((all) => all.map((l) => (l.key === key ? { ...l, minutes } : l)));
  const remove = (key: string) => setLines((all) => all.filter((l) => l.key !== key));
  const setQty = (key: string, name: string, qty: number) =>
    setLines((all) =>
      all.map((l) => {
        if (l.key !== key) return l;
        const has = l.materials.some((m) => m.name === name);
        const materials = has
          ? l.materials.map((m) => (m.name === name ? { ...m, qty } : m)).filter((m) => m.qty > 0)
          : [...l.materials, { name, qty }];
        return { ...l, materials };
      }),
    );
  const redraft = (key: string, alt: Alt) =>
    setLines((all) =>
      all.map((l) =>
        l.key === key
          ? {
              ...l,
              ...alt,
              minutes: alt.ai,
              peers: START.find((x) => x.key === key)?.title === alt.title ? l.peers : null,
              redraftedFrom:
                START.find((x) => x.key === key)?.title === alt.title
                  ? undefined
                  : (l.redraftedFrom ?? l.title),
            }
          : l,
      ),
    );
  return { lines, setMinutes, remove, setQty, redraft };
}

/** A: Compact list. Every line on one screen; tap a line for its materials and scope. */
function A({ full }: { full?: boolean }) {
  const { lines, setMinutes, remove } = useLines();
  const { pay, busy, delta } = usePay(lines);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className={`q-phone${full ? ' q-full' : ''}`}>
      <Head pay={pay} busy={busy} delta={delta} job="Fix tap, patch wall hole" />
      <div className="q-body">
        {lines.map((l) => (
          <div key={l.key} className={`q-line${toBen(l) ? ' ben' : ''}`}>
            <div className="q-row">
              <p className="q-lt">{l.title}</p>
              <BenPill line={l} />
            </div>
            <div className="q-row">
              <Stepper line={l} set={(m) => setMinutes(l.key, m)} />
              <button
                className="q-link"
                aria-expanded={open === l.key}
                onClick={() => setOpen(open === l.key ? null : l.key)}
              >
                {open === l.key ? 'Less' : `${l.materials.length} material · scope`}
              </button>
            </div>
            {open === l.key && (
              <>
                <div className="q-mats">
                  {l.materials.map((m) => (
                    <span key={m.name} className="q-pill">
                      {m.qty} × {m.name}
                    </span>
                  ))}
                  <button className="q-link">+ Material</button>
                </div>
                <ul className="q-list">
                  {l.included.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                  {l.excluded.map((x) => (
                    <li key={x}>Not included: {x}</li>
                  ))}
                </ul>
                <button className="q-link" style={{ alignSelf: 'flex-start' }} onClick={() => remove(l.key)}>
                  Remove this line
                </button>
              </>
            )}
          </div>
        ))}
        <button className="q-link" style={{ alignSelf: 'flex-start' }}>
          + Add work from the list
        </button>
      </div>
      <Foot lines={lines} />
    </div>
  );
}

/** Quick: a sitting rabbit in outline, ears up. */
function Rabbit() {
  return (
    <>
      <path d="M5 19c0-4.4 3.1-7.5 7-7.5 2.6 0 4.5 1.6 4.5 3.8 0 2.2-1.5 3.7-3.7 3.7H5z" />
      <circle cx="16.5" cy="9.5" r="2.5" />
      <path d="M15.6 7.2 14.5 2.5M17.6 7.1l1.3-4.4" />
      <circle cx="4" cy="16" r="1" />
    </>
  );
}

/** Slow: a tortoise in outline, shell up, head out. */
function Tortoise() {
  return (
    <>
      <path d="M3 16.5c0-4.2 3.6-7.5 8-7.5s8 3.3 8 7.5z" />
      <path d="M8 16.5l3-4.5 3 4.5" />
      <path d="M19 14.5h1.8a1.6 1.6 0 0 1 0 3.2H19" />
      <path d="M6 16.5v2.5M15 16.5v2.5" />
    </>
  );
}

/** Where his time sits: the steps he may take himself, and beyond them Ben. */
/** A material on the line: one tap less, one tap more; at nought it comes off. */
function MatChip({ name, qty, set }: { name: string; qty: number; set: (q: number) => void }) {
  return (
    <div className="q-mchip">
      <button aria-label={`One fewer ${name}`} onClick={() => set(qty - 1)}>
        −
      </button>
      <span>
        <b>{qty}</b> × {name}
        <em className="q-cost">{pence((COST[name] ?? 0) * qty)}</em>
      </span>
      <button aria-label={`One more ${name}`} onClick={() => set(qty + 1)}>
        +
      </button>
    </div>
  );
}

/** One big tile and up to two small ones; the last says how many more. Tap opens the viewer. */
/**
 * The line's photos and video, swiped in place. The strip keeps its own swipe (overscroll is
 * contained), so a swipe on the photo moves the photos and a swipe elsewhere moves the line.
 */
/** Full screen over the whole phone, swiped through the line's photos and video. */
function FullView({ items, start, close }: { items: Media[]; start: number; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(start);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTo({ left: start * el.clientWidth, behavior: 'instant' });
  }, [start]);
  return (
    <div
      className="q-fullview"
      role="dialog"
      aria-modal="true"
      aria-label="Customer photos and video, full screen"
      onKeyDown={(e) => e.key === 'Escape' && close()}
    >
      <div className="q-row" style={{ padding: '8px 12px' }}>
        <span aria-live="polite">
          {at + 1} / {items.length}
        </span>
        <Button variant="slate" block={false} autoFocus onClick={close}>
          Close
        </Button>
      </div>
      <div
        ref={ref}
        className="q-vtrack"
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
      >
        {items.map((m, i) => (
          <div key={i} className="q-vslide">
            {m.clip ? (
              <video
                src={m.clip}
                poster={m.src}
                controls
                autoPlay={i === start}
                muted
                loop
                playsInline
                aria-label={m.alt}
              />
            ) : (
              <img src={m.src} alt={m.alt} />
            )}
          </div>
        ))}
      </div>
      <p style={{ margin: 0, padding: '8px 16px 16px', fontSize: 14, color: 'var(--slate-300)' }}>
        {items[at]?.alt}
      </p>
    </div>
  );
}

const WORK_URL = '/__variants?s=work&sent=1';
/** After Send quote: the quote flies off, then he is back on his Work tab. */
function QuoteSent({ to, pay }: { to: 'alex' | 'ben'; pay: number }) {
  useEffect(() => {
    const t = setTimeout(() => location.assign(WORK_URL), 2800);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="q-sent" role="status" aria-live="polite">
      <span className="q-sentdoc" aria-hidden="true">
        <svg viewBox="0 0 64 64">
          <path d="M8 30L56 8 44 56 32 38z" />
          <path d="M32 38L56 8" />
        </svg>
        <svg className="q-senttick" viewBox="0 0 64 64">
          <path d="M18 33l9 9 19-20" />
        </svg>
      </span>
      <b className="q-senth">{to === 'alex' ? 'Quote sent to Alex' : 'Sent to Ben to check'}</b>
      <span className="q-sents">
        {to === 'alex'
          ? `About ${pounds(pay)} for you once Alex books. We'll tell you.`
          : 'A time is outside your steps. Ben looks first, then it goes to Alex.'}
      </span>
      <button className="q-sentback" autoFocus onClick={() => location.assign(WORK_URL)}>
        Back to my work
      </button>
    </div>
  );
}

/** One photo's step in a strip: a full width, or a portrait card and its gap when cards peek. */
const stepOf = (el: HTMLElement) => {
  const first = el.firstElementChild as HTMLElement | null;
  return first && first.offsetWidth < el.clientWidth ? first.offsetWidth + 8 : el.clientWidth;
};
function PhotoStrip({
  items,
  title,
  tall,
  said,
  focus,
  taps,
  fill,
}: {
  items: Media[];
  title: string;
  tall?: boolean;
  /** Opens the customer's own words for this line. */
  said?: () => void;
  /** Jump to a photo: `n` changes on each request so the same photo can be asked for twice. */
  focus?: { i: number; n: number };
  /** Tap the left or right half to step through, with bars on top; the swipe is left for deciding. */
  taps?: boolean;
  /** Fill its parent: the photo is the whole card. */
  fill?: boolean;
}) {
  const strack = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strack.current;
    if (focus && el) el.scrollTo({ left: focus.i * stepOf(el), behavior: 'smooth' });
  }, [focus]);
  const [at, setAt] = useState(0);
  const [full, setFull] = useState<number | null>(null);
  if (!items.length)
    return (
      <div
        className={`q-mosaic q-m1 q-empty${fill ? ' q-emptyfill' : ''}`}
        role="img"
        aria-label="No photos for this line"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
          <circle cx="12" cy="13" r="3.5" />
          <path d="M3 3l18 18" />
        </svg>
      </div>
    );
  return (
    <div className={`q-strip${tall ? ' q-tall' : ''}${taps ? ' q-taps' : ''}${fill ? ' q-fill' : ''}`}>
      <div
        ref={strack}
        className="q-strack"
        role="list"
        aria-label={`${items.length} customer photos and videos of ${title}, swipe to see them`}
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / stepOf(e.currentTarget)))}
      >
        {items.map((m, i) => (
          <div key={i} role="listitem" className="q-sslide">
            <img className="q-blur" src={m.src} alt="" aria-hidden="true" />
            {m.clip ? (
              <AutoVideo clip={m.clip} poster={m.src} label={m.alt} />
            ) : (
              <img src={m.src} alt={m.alt} />
            )}
            {m.clip && <span className="q-len">▶ {m.length}</span>}
            <button className="q-expand" onClick={() => setFull(i)} aria-label={`Full screen: ${m.alt}`}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
              </svg>
            </button>
          </div>
        ))}
      </div>
      {full !== null && <FullView items={items} start={full} close={() => setFull(null)} />}
      {said && (
        <button
          className="q-saidbtn"
          onClick={said}
          aria-label="Their words: open the conversation at this line"
        >
          <ChatIcon />
          Their words
        </button>
      )}
      <span className="q-scount" aria-hidden="true">
        {at + 1} / {items.length}
      </span>
      {taps && items.length > 1 && (
        <>
          <button
            className="q-tapzone left"
            aria-label="Previous photo"
            disabled={at === 0}
            onClick={() => strack.current?.scrollTo({ left: (at - 1) * stepOf(strack.current) })}
          />
          <button
            className="q-tapzone right"
            aria-label="Next photo"
            disabled={at === items.length - 1}
            onClick={() => strack.current?.scrollTo({ left: (at + 1) * stepOf(strack.current) })}
          />
          <span className="q-sbars" aria-hidden="true">
            {items.map((_, i) => (
              <i key={i} className={i <= at ? 'on' : ''} />
            ))}
          </span>
        </>
      )}
      <span className="q-sdots" aria-hidden="true">
        {items.map((_, i) => (
          <i key={i} className={i === at ? 'on' : ''} />
        ))}
      </span>
    </div>
  );
}

/** A list held to a fixed number of rows, so every line page keeps the same shape. */
function Capped({
  title,
  items,
  max,
  ordered,
  action,
  note,
}: {
  title: string;
  items: string[];
  note?: string;
  max: number;
  ordered?: boolean;
  action?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, max);
  const rest = items.length - max;
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <div className="q-scope">
      <div className="q-row">
        <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
          {title}
        </span>
        {action}
      </div>
      <Tag className={ordered ? 'q-steps' : 'q-list q-assume'}>
        {shown.map((x, n) => (
          <li
            key={x}
            style={
              ordered
                ? ({
                    '--t': `${(n / Math.max(1, items.length - 1)) * 100}%`,
                    '--t2': `${((n + 1) / Math.max(1, items.length - 1)) * 100}%`,
                  } as CSSProperties)
                : undefined
            }
          >
            {ordered && <span className="q-sicon" aria-hidden="true" />}
            {x}
          </li>
        ))}
      </Tag>
      {note && <span className="q-cover">{note}</span>}
      {rest > 0 && (
        <button
          className="q-link"
          style={{ alignSelf: 'flex-start' }}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show less' : `+${rest} more`}
        </button>
      )}
    </div>
  );
}

type Verdict = { kind: 'ok' | 'unsure'; needs: string[] };
type Route = 'message' | 'call' | 'visit';
/** Other fixes the AI prepared with each draft line, each a whole job: steps, time, materials. */
type Alt = Pick<
  Line,
  'title' | 'ai' | 'step' | 'steps' | 'assumptions' | 'materials' | 'excluded' | 'included'
>;
const ALTS: Record<string, Alt[]> = {
  fan: [
    {
      title: 'Replace the fan unit like for like',
      ai: 75,
      step: 15,
      steps: [
        'Power off at the isolator',
        'Take out the old unit',
        'Fit the new unit to the same wiring',
        'Test',
      ],
      assumptions: ['A standard 100mm fan with an isolator', 'No wiring change needed'],
      materials: [{ name: 'Extractor fan, 100mm, with timer', qty: 1 }],
      excluded: ['Rewiring or moving the fan'],
      included: ['Swap the fan for a quiet one on the same wiring'],
    },
  ],
  tap: [
    {
      title: 'Replace the kitchen tap',
      ai: 90,
      step: 15,
      steps: [
        'Isolate the water under the sink',
        'Disconnect and remove the old tap',
        'Fit the new tap and connectors',
        'Water back on, test for leaks',
      ],
      assumptions: ['Isolation valves under the sink work', 'A standard single-hole sink fitting'],
      materials: [{ name: 'Standard kitchen mixer tap', qty: 1 }],
      excluded: ['Replacing the sink or worktop'],
      included: [],
    },
    {
      title: 'Reseal round the tap base',
      ai: 45,
      step: 15,
      steps: ['Isolate the water', 'Tighten the tap fixing', 'Reseal round the base', 'Test for leaks'],
      assumptions: ['Tap body is not cracked'],
      materials: [{ name: 'Silicone sealant', qty: 1 }],
      excluded: ['A new tap'],
      included: [],
    },
  ],
  wall: [
    {
      title: 'Replace the damaged plasterboard section',
      ai: 240,
      step: 30,
      steps: [
        'Cut out the damaged section to the studs',
        'Fix a new plasterboard piece',
        'Tape and fill the joins',
        'Sand ready for paint',
      ],
      assumptions: ['No pipes or cables in the section', 'The studs are sound'],
      materials: [{ name: 'Plasterboard sheet, 12.5mm', qty: 1 }],
      excluded: ['Painting'],
      included: [],
    },
  ],
};
/** The fixes for a line, the AI's likely one first, in a word or two for the chips. */
const FIX_WORDS: Record<string, string> = {
  'Fix the dripping kitchen tap': 'Swap cartridge',
  'Replace the kitchen tap': 'Replace tap',
  'Reseal round the tap base': 'Reseal base',
  'Patch hallway wall hole': 'Patch',
  'Replace the damaged plasterboard section': 'New board section',
  'Quieten the bathroom extractor fan': 'Clean the fan',
  'Replace the fan unit like for like': 'Replace fan',
};
const fixesFor = (key: string): Alt[] => {
  const first = START.find((l) => l.key === key);
  return first ? [first, ...(ALTS[key] ?? [])] : [];
};
/** Which customer photo backs each assumption. None means no photo shows it. */
const EVIDENCE: Record<string, number> = {
  'Isolation valve under the sink works': 2,
  'Isolation valves under the sink work': 2,
  'Takes a standard 35mm cartridge': 0,
  'A standard single-hole sink fitting': 3,
  'Tap body is not cracked': 0,
  'No bigger than a fist': 0,
};
const NEEDS = ['a photo', 'a video', 'measurements', 'a visit', 'a different fix', 'something else'];
/** Simple outline icons for what would help, with a short word under each. */
const NEED_ICONS: Record<string, { word: string; icon: ReactNode }> = {
  'a photo': {
    word: 'Photo',
    icon: (
      <>
        <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
        <circle cx="12" cy="13" r="3.5" />
      </>
    ),
  },
  'a video': {
    word: 'Video',
    icon: (
      <>
        <rect x="3" y="6" width="13" height="12" rx="2" />
        <path d="M16 10l5-3v10l-5-3" />
      </>
    ),
  },
  measurements: {
    word: 'Measure',
    icon: <path d="M3 15l12-12 6 6-12 12zM7 11l2 2M10 8l2 2M13 5l2 2" />,
  },
  'a visit': {
    word: 'Visit',
    icon: <path d="M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5" />,
  },
  'a different fix': {
    word: 'Wrong fix',
    icon: <path d="M4 8h13l-3-3M20 16H7l3 3" />,
  },
  'something else': {
    word: 'Other',
    icon: (
      <>
        <path d="M4 5h16v11H9l-5 4z" />
        <path d="M9 10.5h.01M12 10.5h.01M15 10.5h.01" />
      </>
    ),
  },
};
const ROUTES: { id: Route; label: string; icon: ReactNode }[] = [
  {
    id: 'message',
    label: 'Message Alex',
    icon: <path d="M4 5h16v11H9l-5 4z" />,
  },
  {
    id: 'call',
    label: 'Call Alex through the Handy number',
    icon: (
      <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
    ),
  },
  {
    id: 'visit',
    label: 'Book a visit: Alex picks a time from a link',
    icon: (
      <>
        <rect x="4" y="5" width="16" height="15" rx="2" />
        <path d="M4 10h16M9 3v4M15 3v4" />
      </>
    ),
  },
];
const DONE: Record<Route, string> = {
  message: 'Sent from you. Alex can reply here.',
  call: 'Calling through the Handy number.',
  visit: 'Sent. They pick a time from the link.',
};
const needsWords = (needs: string[]) =>
  needs.length <= 1 ? (needs[0] ?? '') : `${needs.slice(0, -1).join(', ')} and ${needs[needs.length - 1]}`;
const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
/**
 * The approved WhatsApp templates these sends would use. Meta approves the fixed words; only the
 * variables change. Drafts: none is approved yet.
 */
interface Template {
  id: string;
  parts: (string | { name: string; value: string })[];
  button?: string;
  /** Quick-reply buttons: a tap from the customer opens the window again. */
  replies?: string[];
}
const templateText = (t: Template) => t.parts.map((p) => (typeof p === 'string' ? p : p.value)).join('');

/** The job's stage decides which messages he can tap. Prototype: ?stage=quote|booked|day|after. */
type Stage = 'quote' | 'booked' | 'day' | 'after';
const STAGE_NAMES: Record<Stage, string> = {
  quote: 'Quote',
  booked: 'Booked',
  day: 'On the day',
  after: 'Done',
};
const me = (): Template['parts'] => [
  'Hi ',
  { name: 'first_name', value: FIRST_NAME },
  ", it's ",
  { name: 'handyman_name', value: HANDYMAN_NAME },
  '. ',
];
const clockIn = (minutes: number) =>
  new Date(Date.now() + minutes * 60000)
    .toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(' ', '');
/** One tap-to-send message: its name, what he picks to fill the gap, and the template it makes. */
interface Chip {
  id: string;
  label: string;
  picks?: { label: string; options: string[] };
  make: (pick: string) => Template;
  ready?: boolean;
}
function chipsFor(stage: Stage, ask: Template | undefined, visit: Template): Chip[] {
  if (stage === 'quote')
    return [
      ...(ask ? [{ id: 'ask', label: "Ask for what's missing", make: () => ask, ready: true }] : []),
      { id: 'visit', label: 'Send a visit link', make: () => visit },
    ];
  if (stage === 'booked')
    return [
      {
        id: 'move',
        label: 'Move the booking',
        make: () => ({
          id: 'handy_move_booking',
          parts: [
            ...me(),
            'I need to move your booking on ',
            { name: 'day', value: 'Thursday' },
            ', sorry. Tap below to pick a new time that suits you.',
          ],
          button: 'Pick a time',
        }),
      },
    ];
  if (stage === 'day')
    return [
      {
        id: 'way',
        label: 'On my way',
        picks: { label: 'With you in', options: ['10 min', '20 min', '30 min', '45 min'] },
        make: (pick) => ({
          id: 'handy_on_my_way',
          parts: [
            ...me(),
            "I'm on my way and should be with you around ",
            { name: 'eta', value: clockIn(parseInt(pick, 10)) },
            '. Reply here if anything has changed.',
          ],
          replies: ['See you then'],
        }),
      },
      {
        id: 'late',
        label: 'Running late',
        picks: { label: 'Late by', options: ['15 min', '30 min', '45 min'] },
        make: (pick) => ({
          id: 'handy_running_late',
          parts: [
            ...me(),
            "I'm running about ",
            { name: 'minutes', value: String(parseInt(pick, 10)) },
            " minutes late, sorry. Reply here if that's a problem.",
          ],
          replies: ["That's fine", 'Can we move it?'],
        }),
      },
      {
        id: 'here',
        label: 'Arrived',
        make: () => ({
          id: 'handy_arrived',
          parts: [...me(), "I'm outside now for your booking. See you in a moment."],
        }),
      },
      {
        id: 'door',
        label: "Can't get in",
        make: () => ({
          id: 'handy_cant_get_in',
          parts: [
            ...me(),
            "I'm at the door for your booking but can't get in. Reply here or call this number.",
          ],
          replies: ['Coming now'],
        }),
      },
    ];
  return [
    {
      id: 'done',
      label: 'Job done',
      make: () => ({
        id: 'handy_job_done',
        parts: [
          ...me(),
          'All done: ',
          { name: 'items', value: 'the kitchen tap and the hallway wall' },
          '. Tap below to see the photos and your invoice.',
        ],
        button: 'See the job',
      }),
    },
  ];
}
const thing = (l: Line) => lower(l.title).replace(/^(fix|patch|put up) (the )?/, '');
const listWords = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const FIRST_NAME = 'Alex';
const HANDYMAN_NAME = 'Sam';
function askTemplate(unsure: Line[], verdicts: Record<string, Verdict>, ready: Line[]): Template {
  const needed = listWords(
    unsure.map(
      (l) =>
        `${needsWords(verdicts[l.key]!.needs.filter((n) => n !== 'a visit' && n !== 'a different fix'))} of the ${thing(l)}`,
    ),
  );
  if (ready.length)
    return {
      id: 'handy_quote_more_info_part',
      parts: [
        'Hi ',
        { name: 'first_name', value: FIRST_NAME },
        ", it's ",
        { name: 'handyman_name', value: HANDYMAN_NAME },
        ', your handyman. I can already price the ',
        { name: 'ready_items', value: listWords(ready.map(thing)) },
        '. To finish your quote I need ',
        { name: 'needed', value: needed },
        '. You can reply here.',
      ],
    };
  return {
    id: 'handy_quote_more_info',
    parts: [
      'Hi ',
      { name: 'first_name', value: FIRST_NAME },
      ", it's ",
      { name: 'handyman_name', value: HANDYMAN_NAME },
      ', your handyman. To finish your quote I need ',
      { name: 'needed', value: needed },
      '. You can reply here.',
    ],
  };
}
function visitTemplate(unsure: Line[]): Template {
  return {
    id: 'handy_visit_link',
    parts: [
      'Hi ',
      { name: 'first_name', value: FIRST_NAME },
      ", it's ",
      { name: 'handyman_name', value: HANDYMAN_NAME },
      ", your handyman. I'd like to take a proper look at the ",
      { name: 'items', value: listWords(unsure.map(thing)) },
      ' before I quote. Tap below to pick a time that suits you.',
    ],
    button: 'Pick a time',
  };
}

/** A template as the customer would see it, with the variables marked so he can tell them apart. */
function TemplateBubble({ template }: { template: Template }) {
  return (
    <div className="q-tpl">
      <div className="q-bubble" aria-label="The message Alex will get, from you">
        {template.parts.map((p, i) =>
          typeof p === 'string' ? (
            <span key={i}>{p}</span>
          ) : (
            <mark key={i} className="q-var" title={p.name}>
              {p.value}
            </mark>
          ),
        )}
        {template.button && <span className="q-tbtn">{template.button}</span>}
      </div>
      {template.replies && (
        <span className="q-treplies" aria-label="Quick replies Alex can tap">
          {template.replies.map((r) => (
            <span key={r}>{r}</span>
          ))}
        </span>
      )}
      <span className="q-tplid">
        WhatsApp template <code>{template.id}</code> · needs Meta approval
      </span>
    </div>
  );
}

/** Everything he wants to see before he commits: size, his changes, the promise, the shopping, what next. */
/**
 * Prototype stand-ins for what a handyman around here usually makes in a day. The real figures need
 * a source (open question in the handover); never shown as an hourly rate.
 */
const AREA_DAY = { low: 12000, average: 17500, high: 25000, area: 'Nottingham' };

/** Where this job's pay sits, worked out as a day, against what handymen around here usually make. */
function DayRateScale({ pay, minutes }: { pay: number; minutes: number }) {
  if (!minutes) return null;
  const day = Math.round((pay * 480) / minutes / 500) * 500;
  const at = (p: number) =>
    `${Math.min(100, Math.max(0, ((p - AREA_DAY.low) / (AREA_DAY.high - AREA_DAY.low)) * 100))}%`;
  const vs = day - AREA_DAY.average;
  const verdict = vs >= 1000 ? 'Above average' : vs <= -1000 ? 'Below average' : 'About average';
  return (
    <div
      className="q-scale"
      role="img"
      aria-label={`This job works out at about ${pounds(day)} a day. Handymen in ${AREA_DAY.area} average ${pounds(AREA_DAY.average)} a day. ${verdict}.`}
    >
      <div className="q-row">
        <span>
          Works out at <b>{pounds(day)} a day</b>
        </span>
        <span className={`q-scaletag${vs >= 1000 ? ' up' : vs <= -1000 ? ' down' : ''}`}>{verdict}</span>
      </div>
      <div className="q-scalebar" aria-hidden="true">
        <i className="q-scaleavg" style={{ left: at(AREA_DAY.average) }} />
        <i className="q-scaleyou" style={{ left: at(day) }} />
      </div>
      <div className="q-scalelabels" aria-hidden="true">
        <span>{pounds(AREA_DAY.low)}</span>
        <span style={{ left: at(AREA_DAY.average) }}>
          {AREA_DAY.area} average {pounds(AREA_DAY.average)}
        </span>
        <span>{pounds(AREA_DAY.high)}</span>
      </div>
    </div>
  );
}

function ReadyReview({
  lines,
  jump,
  openThread,
  pay,
  contact = true,
}: {
  lines: Line[];
  jump: (i: number) => void;
  openThread: (h: number[]) => void;
  pay: number;
  contact?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const minutes = lines.reduce((t, l) => t + l.minutes, 0);
  const materials = materialsOf(lines);
  return (
    <>
      {contact && <Flags lines={lines} openThread={openThread} jump={jump} quiet />}
      {
        <div className="q-paper q-doc">
          <div className="q-dochead">
            <Wordmark onLight />
            <span className="q-docref">Quote</span>
          </div>
          <div className="q-me">
            <Avatar initials="SS" size={48} />
            <div className="q-mewho">
              <b>Sam Sample</b>
              <span>Your handyman</span>
              <span className="q-mechips">
                <span>★ 4.9 · 126 jobs</span>
                <span>Vetted by Handy</span>
                <span>Insured</span>
              </span>
            </div>
          </div>
          <div className="q-docfor">
            <span>For Alex · Nottingham NG5</span>
            {contact && (
              <span className="q-contact">
                <button
                  className="q-cbtn"
                  onClick={() => openThread([])}
                  aria-label="Conversation with Alex: read and write"
                >
                  <ChatIcon />
                </button>
                <button className="q-cbtn" aria-label="Call Alex through the Handy number">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
                  </svg>
                </button>
              </span>
            )}
          </div>
          {lines.map((x, i) => (
            <div key={x.key} className="q-pline">
              <div className="q-row">
                <button
                  className="q-tap"
                  style={{ fontWeight: 700, flex: 1 }}
                  onClick={() => jump(i)}
                  aria-label={`Change ${x.title}`}
                >
                  {x.title}
                </button>
                <span className="q-pill">{label(x.minutes)}</span>
              </div>
              <button
                className="q-link"
                style={{ alignSelf: 'flex-start' }}
                aria-expanded={open === x.key}
                onClick={() => setOpen(open === x.key ? null : x.key)}
              >
                {open === x.key ? 'Hide steps and assumptions' : 'Steps and assumptions'}
              </button>
              {open === x.key && (
                <>
                  <span className="q-sub q-rsteps-h">Steps</span>
                  <ol className="q-steps q-rsteps">
                    {x.steps.map((t, n) => (
                      <li
                        key={t}
                        style={
                          {
                            '--t': `${(n / Math.max(1, x.steps.length - 1)) * 100}%`,
                            '--t2': `${((n + 1) / Math.max(1, x.steps.length - 1)) * 100}%`,
                          } as CSSProperties
                        }
                      >
                        <span className="q-sicon" aria-hidden="true" />
                        {t}
                      </li>
                    ))}
                  </ol>
                  <div className="q-rassume">
                    <span className="q-sub">Assumes</span>
                    <ul>
                      {x.assumptions.map((t) => (
                        <li key={t}>{t}</li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          ))}
          <div>
            <span className="q-sub">Not included</span>
            <ul className="q-list" style={{ listStyle: 'disc' }}>
              {lines
                .flatMap((x) => x.excluded)
                .map((x) => (
                  <li key={x}>{x}</li>
                ))}
            </ul>
          </div>
          <div className="q-docearn" aria-live="polite">
            <span className="q-earnlabel">Your earnings · only you see this</span>
            <div className="q-earnrow">
              <span className="q-earnwhat">
                <b>Your pay</b>
                <span>for {workWords(minutes)}</span>
              </span>
              <span className="q-qline" aria-label={`About ${pounds(pay)}`}>
                <span className="q-qabout">About</span>
                <b className="q-qprice">{pounds(pay)}</b>
              </span>
            </div>
            {materials > 0 && (
              <div className="q-earnrow q-earnsub">
                <span>Materials, paid back at cost</span>
                <span>{pence(materials)}</span>
              </div>
            )}
            <DayRateScale pay={pay} minutes={minutes} />
          </div>
        </div>
      }
    </>
  );
}

/** The evidence first: their words; open it for the whole conversation, this line's part lit. */
function Why({ k }: { k: string }) {
  const [open, setOpen] = useState(false);
  const first = useRef<HTMLParagraphElement>(null);
  const w = WHY[k];
  useEffect(() => {
    if (open) first.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  if (!w) return null;
  const mine = w.msgs ?? [];
  return (
    <div className={`q-why${open ? ' open' : ''}`}>
      <button
        className="q-whyhead"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        aria-label={`Why this line: they said ${w.said} ${open ? 'Hide' : 'Show'} the conversation`}
      >
        <span className="q-whytext">
          <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
            Why this line
          </span>
          <q className="q-said">{w.said}</q>
          <span className="q-from">{w.from.join(' · ')}</span>
        </span>
        <svg className="q-chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="q-whybody">
          <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
            {w.when} · details hidden until booked
          </span>
          <div className="q-thread">
            {THREAD.map((m, i) => (
              <p
                key={i}
                ref={i === mine[0] ? first : undefined}
                className={`q-msg ${m.who}${mine.includes(i) ? ' hl' : ' dim'}`}
              >
                {m.text}
              </p>
            ))}
          </div>
          <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
            How we read it
          </span>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--slate-200)' }}>{w.reasoning}</p>
        </div>
      )}
    </div>
  );
}

/** The whole conversation, opened from anywhere; the part a line came from is highlighted. */
function ThreadSheet({
  highlight,
  close,
  ready,
  visit,
  onReadySent,
}: {
  highlight: number[];
  close: () => void;
  /** A drafted message for the lines he was not sure about, ready to send with one tap. */
  ready?: Template;
  visit: Template;
  onReadySent?: () => void;
}) {
  const [readySent, setReadySent] = useState(false);
  const [stage, setStage] = useState<Stage>(() => {
    const s = new URLSearchParams(window.location.search).get('stage');
    return s === 'booked' || s === 'day' || s === 'after' ? s : 'quote';
  });
  const [chip, setChip] = useState<Chip | null>(null);
  const [pick, setPick] = useState('');
  const chips = chipsFor(stage, readySent ? undefined : ready, visit);
  const first = useRef<HTMLParagraphElement>(null);
  const [draft, setDraft] = useState('');
  const [sent, setSent] = useState<{ text: string; held: boolean; template?: boolean }[]>([]);
  // Prototype: ?window=shut plays the WhatsApp window shut (24 hours since Alex last wrote).
  const [open, setOpen] = useState(
    () => new URLSearchParams(window.location.search).get('window') !== 'shut',
  );
  const [nudged, setNudged] = useState(false);
  const [replied, setReplied] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sent.length) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [sent, replied]);
  // Window shut: Send works as normal. The first send also sends the nudge, and his words wait
  // for Alex's reply. He never has to know a nudge exists.
  const send = (text: string) => {
    if (!open) setNudged(true);
    setSent((all) => [...all, { text, held: !open }]);
  };
  const reply = () => {
    setReplied(true);
    setOpen(true);
    setSent((all) => all.map((m) => ({ ...m, held: false })));
  };
  useEffect(() => {
    first.current?.scrollIntoView({ block: 'center' });
  }, []);
  return (
    <div
      className="q-sheet q-full-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="The whole conversation"
      onKeyDown={(e) => e.key === 'Escape' && close()}
    >
      <div className="q-row">
        <b style={{ fontSize: 17 }}>Conversation</b>
        <button className="q-xbtn" autoFocus onClick={close} aria-label="Close the conversation">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
        {stage === 'quote' ? 'Their WhatsApp · details hidden until booked' : 'Their WhatsApp'}
      </span>
      <div ref={list} className="q-thread q-thread-all">
        {THREAD.map((m, i) => (
          <Fragment key={i}>
            <p
              ref={i === highlight[0] ? first : undefined}
              className={`q-msg ${m.who}${highlight.includes(i) ? ' hl' : ''}`}
            >
              {stage !== 'quote' && m.text.startsWith('[Address hidden')
                ? '[Address shared · on the job]'
                : m.text}
            </p>
            {THREAD_EVENTS.filter(
              (e) => e.after === i && STAGE_ORDER.indexOf(e.stage) <= STAGE_ORDER.indexOf(stage),
            ).map((e) => (
              <p key={e.text} className={`q-event${e.tone ? ` ${e.tone}` : ''}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {EVENT_ICONS[e.icon]}
                </svg>
                {e.text}
              </p>
            ))}
          </Fragment>
        ))}
        {nudged && (
          <p className="q-msg desk q-nudge">
            Hi Alex, it&apos;s Sam, your handyman. I have a quick question about your hallway wall hole and
            dripping kitchen tap. Reply here and I&apos;ll send it over.
            <span className="q-via">Nudge · approved WhatsApp message</span>
          </p>
        )}
        {replied && <p className="q-msg customer">Hi, yes of course, what is it?</p>}
        {sent.map((m, i) => (
          <p key={`s${i}`} className={`q-msg desk${m.held ? ' q-held' : ''}`}>
            {m.text}
            <span className="q-via">
              {m.held
                ? 'Waiting · goes when Alex replies'
                : m.template
                  ? 'Template · from you, through the Handy number'
                  : 'From you, through the Handy number'}
            </span>
          </p>
        ))}
        {nudged && !replied && (
          <button className="q-link q-demo" onClick={reply}>
            Prototype only: Alex replies
          </button>
        )}
      </div>
      <div className="q-stage" role="group" aria-label="Prototype only: the job's stage">
        {(Object.keys(STAGE_NAMES) as Stage[]).map((k) => (
          <button key={k} aria-pressed={stage === k} onClick={() => setStage(k)}>
            {STAGE_NAMES[k]}
          </button>
        ))}
      </div>
      <div className="q-chips" role="group" aria-label="Messages you can send with a tap">
        {chips.map((c) => (
          <button
            key={c.id}
            className={`q-chip${c.ready ? ' ready' : ''}`}
            onClick={() => {
              setPick(c.picks?.options[1] ?? c.picks?.options[0] ?? '');
              setChip(c);
            }}
          >
            {c.ready && <i aria-hidden="true" />}
            {c.label}
          </button>
        ))}
      </div>
      {chip && (
        <div
          className="q-tplsheet"
          role="dialog"
          aria-modal="true"
          aria-label={chip.label}
          onKeyDown={(e) => e.key === 'Escape' && setChip(null)}
        >
          <b style={{ fontSize: 17 }}>{chip.label}</b>
          {chip.picks && (
            <div className="q-picks" role="radiogroup" aria-label={chip.picks.label}>
              <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                {chip.picks.label}
              </span>
              <span className="q-pickrow">
                {chip.picks.options.map((o) => (
                  <button key={o} role="radio" aria-checked={pick === o} onClick={() => setPick(o)}>
                    {o}
                  </button>
                ))}
              </span>
            </div>
          )}
          <TemplateBubble template={chip.make(pick)} />
          <Button
            variant="amber"
            size="lg"
            onClick={() => {
              setSent((all) => [
                ...all,
                { text: templateText(chip.make(pick)), held: false, template: true },
              ]);
              if (chip.id === 'ask') {
                setReadySent(true);
                onReadySent?.();
              }
              setChip(null);
            }}
          >
            Send
          </Button>
          <button className="q-link" autoFocus onClick={() => setChip(null)}>
            Cancel
          </button>
        </div>
      )}
      {/* Normal sending needs no words; a line shows only while his messages wait for Alex. */}
      {!open && nudged && (
        <span className="q-window" role="status">
          <i aria-hidden="true" />
          Alex has been nudged. Your messages go when they reply.
        </span>
      )}
      <form
        className="q-compose"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) send(draft.trim());
          setDraft('');
        }}
      >
        <label className="sr" htmlFor="q-msgbox">
          Write to Alex
        </label>
        <input
          id="q-msgbox"
          className="hs-field"
          placeholder="Write to Alex"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button className="q-sendbtn" aria-label="Send to Alex">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 12l16-8-6 16-2-6z" />
          </svg>
        </button>
      </form>
    </div>
  );
}

/** Only what needs him: requests no line covers, and times he changed. Otherwise one all-clear. */
function Flags({
  lines,
  openThread,
  jump,
  quiet,
}: {
  lines: Line[];
  openThread: (h: number[]) => void;
  jump?: (i: number) => void;
  quiet?: boolean;
}) {
  const [left, setLeft] = useState<string[]>([]);
  const missing = ASKS.filter((a) => !lines.some((l) => l.key === a.line) && !left.includes(a.text));
  const changed = lines.filter((l) => l.minutes !== l.ai);
  if (missing.length === 0 && changed.length === 0 && quiet) return null;
  if (missing.length === 0 && changed.length === 0)
    return (
      <div className="q-ask ok">
        <span className="q-askmark" aria-hidden="true">
          ✓
        </span>
        <span className="q-asktext">
          <b>
            {left.length ? 'Everything they asked for is sorted' : 'Everything they asked for is covered'}
          </b>
          <small>
            {left.length
              ? `${left.length} left out on purpose, shown to them under Not included`
              : 'Sending the draft times as they were'}
          </small>
        </span>
      </div>
    );
  return (
    <div className="q-group">
      {missing.map((a) => (
        <div key={a.text} className="q-ask miss">
          <span className="q-askmark" aria-hidden="true">
            !
          </span>
          <span className="q-asktext">
            <b>{a.text}</b>
            <small>They asked for this. It is not on the quote.</small>
            <span className="q-askact">
              <button className="q-link">+ Add it</button>
              <button className="q-link" onClick={() => setLeft([...left, a.text])}>
                Leave it out
              </button>
            </span>
          </span>
          <button
            className="q-askchat"
            onClick={() => openThread([a.msg])}
            aria-label={`See where they said: ${a.text}`}
          >
            <ChatIcon />
          </button>
        </div>
      ))}
      {changed.map((l) => (
        <button
          key={l.key}
          className="q-ask q-tap"
          onClick={() => jump?.(lines.indexOf(l))}
          aria-label={`Change ${l.title}`}
        >
          <span className="q-askmark" aria-hidden="true">
            ✎
          </span>
          <span className="q-asktext">
            <b>{l.title}</b>
            <small>
              You changed the time: {label(l.ai)} → {label(l.minutes)}
              {toBen(l) ? ' · goes to Ben' : ''}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  );
}

/** Not sure, in words, at the top of the line. A line that looks right needs no mark. */
function VerdictPill({ verdict }: { verdict?: Verdict }) {
  if (verdict?.kind !== 'unsure') return null;
  return <span className="q-pill ben">Not sure</span>;
}

/** B: One line at a time, swiped like the offer's photos. Photo, what is included, a big stepper. */
function B({ full }: { full?: boolean }) {
  const { lines, setMinutes, remove, setQty, redraft } = useLines();
  const [altsFor, setAltsFor] = useState<string | null>(null);
  const { pay } = usePay(lines);
  const [at, setAt] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const [unsureFor, setUnsureFor] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  // Prototype: ?thread=1 opens on the conversation, as the Messages inbox does.
  const [threadAt, setThreadAt] = useState<number[] | null>(() =>
    new URLSearchParams(window.location.search).get('thread') === '1' ? [] : null,
  );
  const fromInbox = useRef(new URLSearchParams(window.location.search).get('thread') === '1');
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [route, setRoute] = useState<Route | null>(null);
  const [done, setDone] = useState<Route | null>(null);
  // Prototype: ?lean=1 plays the leaner pages: contact in the top bar, one summary line per line.
  const [lean] = useState(() => new URLSearchParams(window.location.search).get('lean') !== '0');
  const [focus, setFocus] = useState<{ key: string; i: number; n: number } | null>(null);
  const [fixFor, setFixFor] = useState<string | null>(null);
  const [sentQuote, setSentQuote] = useState<'alex' | 'ben' | null>(null);
  const [allChecks, setAllChecks] = useState<string | null>(null);
  // Lean: the line card is swiped to decide, Tinder-style. Right is Looks right, left is Not sure.
  const [dx, setDx] = useState(0);
  const drag = useRef<{ x: number; y: number; on: boolean; moved: boolean } | null>(null);
  const SWIPE = 90;
  const [visitOpen, setVisitOpen] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const last = lines.length;
  const go = (n: number) => {
    const el = track.current;
    const to = Math.max(0, Math.min(last, n));
    if (el) el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' });
    setAt(to);
  };
  const judge = (key: string, verdict: Verdict) => {
    setVerdicts((all) => ({ ...all, [key]: verdict }));
    setDone(null);
    go(at + 1);
  };
  const ready = lines.filter((l) => verdicts[l.key]?.kind !== 'unsure');
  const unsure = lines.filter((l) => verdicts[l.key]?.kind === 'unsure');
  const chosen: Route = route ?? 'message';
  const current = lines[at];
  const notSure = () => {
    if (!current) return;
    setPicked(verdicts[current.key]?.kind === 'unsure' ? verdicts[current.key]!.needs : []);
    setUnsureFor(current.key);
  };
  const undo = () => {
    const back = lines[at - 1];
    if (!back) return;
    setVerdicts((all) => {
      const next = { ...all };
      delete next[back.key];
      return next;
    });
    go(at - 1);
  };
  const cardEvents = (i: number) =>
    lean && i === at
      ? {
          onPointerDown: (e: React.PointerEvent) => {
            // The materials pills scroll sideways themselves; a drag there is not a decision.
            if ((e.target as HTMLElement).closest('.q-matpills')) return;
            drag.current = { x: e.clientX, y: e.clientY, on: false, moved: false };
          },
          onPointerMove: (e: React.PointerEvent) => {
            const d = drag.current;
            if (!d) return;
            const mx = e.clientX - d.x;
            const my = e.clientY - d.y;
            if (!d.on && Math.abs(mx) > 12 && Math.abs(mx) > Math.abs(my)) {
              d.on = true;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }
            if (d.on) {
              d.moved = true;
              setDx(mx);
            }
          },
          onPointerUp: () => {
            const d = drag.current;
            drag.current = null;
            if (!d?.on) return;
            const end = dx;
            setDx(0);
            if (end > SWIPE && current) judge(current.key, { kind: 'ok', needs: [] });
            else if (end < -SWIPE) notSure();
          },
          onPointerCancel: () => {
            drag.current = null;
            setDx(0);
          },
          onClickCapture: (e: React.MouseEvent) => {
            if (dx !== 0) e.stopPropagation();
          },
          style: {
            transform: dx ? `translateX(${dx}px) rotate(${dx / 25}deg)` : undefined,
            transition: dx ? 'none' : 'transform .2s ease',
            touchAction: 'pan-y' as const,
          },
        }
      : {};
  return (
    <div className={`q-phone${full ? ' q-full' : ''}`}>
      {sentQuote && <QuoteSent to={sentQuote} pay={pay} />}
      <div className={`q-topbar${lean ? ' q-topbar-lean' : ''}`}>
        {lean ? (
          <span className="q-whorow">
            <button
              className="q-me-btn"
              aria-label="Your account: work, profile and sign out"
              onClick={() => setMeOpen(true)}
            >
              <Avatar initials="SS" size={32} />
            </button>
            <span className="q-who">Alex · NG5</span>
          </span>
        ) : (
          <span />
        )}
        {lean && lines.length > 4 ? (
          <span className="q-pagecount" aria-live="polite">
            {at < lines.length ? `${at + 1} / ${lines.length}` : 'Quote'}
          </span>
        ) : (
          <div className="q-dots" aria-hidden={!lean}>
            {[...lines, null].map((l, i) =>
              lean ? (
                <button
                  key={i}
                  className="q-dotbtn"
                  aria-label={l ? `Go to line ${i + 1}: ${l.title}` : 'Go to the quote'}
                  aria-current={i === at ? 'step' : undefined}
                  onClick={() => go(i)}
                >
                  <i
                    className={`${i === at ? 'on' : ''}${l && verdicts[l.key]?.kind === 'unsure' ? ' unsure' : ''}`}
                  />
                </button>
              ) : (
                <i
                  key={i}
                  className={`${i === at ? 'on' : ''}${l && verdicts[l.key]?.kind === 'unsure' ? ' unsure' : ''}`}
                />
              ),
            )}
          </div>
        )}
        {lean ? (
          <span className="q-topicons" role="group" aria-label="Contact Alex">
            {ROUTES.map((r) => (
              <button
                key={r.id}
                className="q-topicon"
                aria-label={r.id === 'message' && unsure.length ? `${r.label}: a message is ready` : r.label}
                onClick={() =>
                  r.id === 'message' ? setThreadAt([]) : r.id === 'visit' ? setVisitOpen(true) : undefined
                }
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {r.icon}
                </svg>
                {r.id === 'message' && unsure.length > 0 && <i className="q-badge" aria-hidden="true" />}
              </button>
            ))}
          </span>
        ) : (
          <span />
        )}
      </div>
      <div
        ref={track}
        className={`q-track${lean ? ' q-locked' : ''}`}
        aria-label="Quote lines, swipe to move between them"
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
      >
        {lines.map((l, i) => (
          <section
            key={l.key}
            className={`q-slide q-frame${lean && i === at && dx ? ' q-dragging' : ''}`}
            aria-label={`Line ${i + 1} of ${lines.length}: ${l.title}`}
            {...cardEvents(i)}
          >
            {lean && i === at && dx !== 0 && (
              <span
                className={`q-stamp ${dx > 0 ? 'ok' : 'unsure'}`}
                style={{ opacity: Math.min(1, Math.abs(dx) / SWIPE) }}
                aria-hidden="true"
              >
                {dx > 0 ? 'Looks right' : 'Not sure'}
              </span>
            )}
            <div className="q-content">
              {lean ? (
                <div className="q-tcard">
                  <PhotoStrip
                    items={MEDIA[l.key] ?? []}
                    title={l.title}
                    taps
                    fill
                    focus={focus?.key === l.key ? focus : undefined}
                  />
                  <button
                    className="q-bin q-tbin"
                    onClick={() => remove(l.key)}
                    aria-label={`Not needed: remove ${l.title} from the quote`}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
                    </svg>
                  </button>
                  <div className="q-tover">
                    <h2 className="q-ttitle">{l.title}</h2>
                    {fixesFor(l.key).length > 1 && (
                      <button
                        className="q-tfix"
                        onClick={() => setFixFor(l.key)}
                        aria-label={`The fix: ${FIX_WORDS[l.title] ?? l.title}. Change it`}
                      >
                        {FIX_WORDS[l.title] ?? l.title}
                        {fixesFor(l.key)[0]?.title === l.title && <small>Likely</small>}
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 9l6 6 6-6" />
                        </svg>
                      </button>
                    )}
                    <ul className="q-tchecks" aria-label="What this price assumes">
                      {[...l.assumptions]
                        .sort((a, b) => Number(EVIDENCE[a] !== undefined) - Number(EVIDENCE[b] !== undefined))
                        .slice(0, allChecks === l.key ? undefined : 2)
                        .map((a) => {
                          const at = EVIDENCE[a];
                          const seen = at !== undefined && (MEDIA[l.key]?.length ?? 0) > at;
                          return (
                            <li key={a}>
                              <button
                                className={seen ? 'ok' : 'none'}
                                onClick={() => {
                                  if (seen) setFocus({ key: l.key, i: at, n: Date.now() });
                                  else {
                                    setPicked(['a photo']);
                                    setUnsureFor(l.key);
                                  }
                                }}
                                aria-label={
                                  seen ? `${a}. Show the photo of it` : `${a}. No photo of this. Ask for one`
                                }
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  {seen ? (
                                    <>
                                      <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
                                      <circle cx="12" cy="13" r="3.5" />
                                    </>
                                  ) : (
                                    <>
                                      <circle cx="12" cy="12" r="9" />
                                      <path d="M12 7v6M12 16.5v.5" />
                                    </>
                                  )}
                                </svg>
                                {a}
                              </button>
                            </li>
                          );
                        })}
                      {l.assumptions.length > 2 && (
                        <li>
                          <button
                            className="more"
                            aria-expanded={allChecks === l.key}
                            onClick={() => setAllChecks(allChecks === l.key ? null : l.key)}
                          >
                            {allChecks === l.key ? 'Show fewer' : `+${l.assumptions.length - 2} more`}
                          </button>
                        </li>
                      )}
                    </ul>
                    {l.assumptions.length > 0 && (
                      <span className="q-guarantee">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" />
                          <path d="M8.5 12l2.5 2.5 4.5-5" />
                        </svg>
                        Wrong? Covered by the Handy guarantee
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="q-row">
                    <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                      Line {i + 1} of {lines.length}
                    </span>
                    <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
                      {l.redraftedFrom && <span className="q-pill">Redrafted</span>}
                      <VerdictPill verdict={verdicts[l.key]} />
                      <BenPill line={l} />
                      <button
                        className="q-bin"
                        onClick={() => remove(l.key)}
                        aria-label={`Not needed: remove ${l.title} from the quote`}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
                        </svg>
                      </button>
                    </span>
                  </div>
                  <p className="q-lt q-one" title={l.title}>
                    {l.title}
                  </p>
                  <PhotoStrip items={MEDIA[l.key] ?? []} title={l.title} />
                  <Why k={l.key} />
                  <Capped title="Steps" items={l.steps} max={4} ordered />
                  <Capped
                    title="Assumes"
                    items={l.assumptions}
                    max={2}
                    note="If any of these turn out wrong, you are covered."
                  />
                </>
              )}
            </div>
            <div className="q-pinned">
              <Stepper line={l} set={(m) => setMinutes(l.key, m)} />
              {lean ? (
                <div className="q-matbar">
                  <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                    Materials
                  </span>
                  <div className="q-matpills" role="list" aria-label={`Materials for ${l.title}`}>
                    {l.materials.map((m) => (
                      <button
                        key={m.name}
                        role="listitem"
                        className="q-matpill"
                        onClick={() => setAdding(l.key)}
                        aria-label={`${m.qty} × ${m.name}. Change materials`}
                      >
                        <b>{m.qty} ×</b> {m.name}
                      </button>
                    ))}
                  </div>
                  <button
                    className="q-matpill add"
                    onClick={() => setAdding(l.key)}
                    aria-label="Add a material"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                </div>
              ) : (
                <button
                  className="q-matrow"
                  onClick={() => setAdding(l.key)}
                  aria-label={`Materials for ${l.title}: ${l.materials.length}. Change them`}
                >
                  <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                    Materials
                  </span>
                  <span>
                    {l.materials.length
                      ? l.materials.map((m) => `${m.qty} × ${m.name}`).join(', ')
                      : 'None yet'}
                  </span>
                  <svg className="q-pen" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />
                  </svg>
                </button>
              )}
            </div>
          </section>
        ))}
        <section className={`q-body q-slide${unsure.length === 0 ? ' q-fullquote' : ''}`} aria-label="Review">
          {unsure.length === 0 ? (
            <ReadyReview
              lines={lines}
              jump={go}
              openThread={(h) => setThreadAt(h)}
              pay={pay}
              contact={!lean}
            />
          ) : (
            <>
              {!lean && <Flags lines={lines} openThread={(h) => setThreadAt(h)} jump={go} />}
              <div className="q-group">
                <span className="q-sub q-ok">Ready to quote · {ready.length}</span>
                {ready.length === 0 && <span className="q-none">Nothing yet</span>}
                {ready.map((x) => (
                  <button
                    key={x.key}
                    className="q-tap q-row q-gl"
                    onClick={() => go(lines.indexOf(x))}
                    aria-label={`Change ${x.title}`}
                  >
                    <span>{x.title}</span>
                    <span className="q-pill">{label(x.minutes)}</span>
                  </button>
                ))}
              </div>
              <div className="q-group">
                <span className="q-sub q-warn">Needs more info · {unsure.length}</span>
                {unsure.map((x) => (
                  <button
                    key={x.key}
                    className="q-tap q-gl"
                    onClick={() => go(lines.indexOf(x))}
                    aria-label={`Change ${x.title}`}
                  >
                    <span className="q-row">
                      <span>{x.title}</span>
                      <span className="q-pill ben">Not sure</span>
                    </span>
                    <span className="q-needs">Needs {needsWords(verdicts[x.key]!.needs)}</span>
                  </button>
                ))}
              </div>
              {done ? (
                <div className="q-donebox" role="status">
                  <b>{DONE[done]}</b>
                  <span>The lines come back to you here when there is something new.</span>
                </div>
              ) : (
                <div className="q-routes">
                  {lean ? (
                    <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                      Message ready to send
                    </span>
                  ) : (
                    <div className="q-row">
                      <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                        {chosen === 'message'
                          ? 'Message ready to send'
                          : chosen === 'call'
                            ? 'Call Alex'
                            : 'Visit link ready to send'}
                      </span>
                      <span className="q-ricons" role="group" aria-label="How to sort the rest">
                        {ROUTES.map((r) => (
                          <button
                            key={r.id}
                            className={`q-ricon${chosen === r.id ? ' on' : ''}`}
                            aria-pressed={chosen === r.id}
                            aria-label={r.label}
                            onClick={() => setRoute(r.id)}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              {r.icon}
                            </svg>
                          </button>
                        ))}
                      </span>
                    </div>
                  )}
                  {chosen === 'call' && (
                    <span className="q-rsub">
                      Through the Handy number, your number hidden. Update the lines after.
                    </span>
                  )}
                  {chosen !== 'call' && (
                    <TemplateBubble
                      template={
                        chosen === 'visit' ? visitTemplate(unsure) : askTemplate(unsure, verdicts, ready)
                      }
                    />
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {threadAt && (
        <ThreadSheet
          highlight={threadAt}
          close={() => {
            // Opened from the Messages inbox: closing goes back there, not to the quote.
            if (fromInbox.current) window.location.href = '/__variants?s=messages';
            else setThreadAt(null);
          }}
          ready={unsure.length && !done ? askTemplate(unsure, verdicts, ready) : undefined}
          visit={visitTemplate(unsure.length ? unsure : lines)}
          onReadySent={() => setDone('message')}
        />
      )}
      {meOpen && (
        <div
          className="q-sheet q-mesheet"
          role="dialog"
          aria-modal="true"
          aria-label="Your account"
          onKeyDown={(e) => e.key === 'Escape' && setMeOpen(false)}
        >
          <div className="q-row">
            <span className="q-whorow">
              <Avatar initials="SS" size={40} />
              <b style={{ fontSize: 17 }}>Sam Sample</b>
            </span>
            <button className="q-xbtn" autoFocus onClick={() => setMeOpen(false)} aria-label="Close">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <nav className="q-menu" aria-label="Your account">
            <a href="/__variants?s=work">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="7" width="18" height="13" rx="2" />
                <path d="M9 7V4h6v3" />
              </svg>
              <span>
                My work
                <small>Offers, quotes to check, booked jobs. This quote is saved.</small>
              </span>
            </a>
            <a href="/__variants?s=picks">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="8" r="3.5" />
                <path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5" />
              </svg>
              <span>My profile and picks</span>
            </a>
            <a href="/">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" />
              </svg>
              <span>Sign out</span>
            </a>
          </nav>
        </div>
      )}
      {fixFor &&
        lines
          .filter((x) => x.key === fixFor)
          .map((x) => (
            <div
              key={x.key}
              className="q-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={`The fix for ${x.title}`}
              onKeyDown={(e) => e.key === 'Escape' && setFixFor(null)}
            >
              <b style={{ fontSize: 17 }}>Which fix?</b>
              <div className="q-fixes" role="radiogroup" aria-label={`The fix for ${x.title}`}>
                {fixesFor(x.key).map((f, n) => (
                  <button
                    key={f.title}
                    role="radio"
                    aria-checked={x.title === f.title}
                    onClick={() => {
                      if (x.title !== f.title) redraft(x.key, f);
                      setFixFor(null);
                    }}
                  >
                    {FIX_WORDS[f.title] ?? f.title}
                    {n === 0 && <small>Likely</small>}
                  </button>
                ))}
                <button
                  role="radio"
                  aria-checked={false}
                  aria-label="Other fix: none of these. Ben's desk sorts it"
                  onClick={() => {
                    setFixFor(null);
                    judge(x.key, { kind: 'unsure', needs: ['a different fix'] });
                  }}
                >
                  Other fix
                </button>
              </div>
              <button className="q-link" autoFocus onClick={() => setFixFor(null)}>
                Cancel
              </button>
            </div>
          ))}
      {visitOpen && (
        <div
          className="q-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Book a visit"
          onKeyDown={(e) => e.key === 'Escape' && setVisitOpen(false)}
        >
          <b style={{ fontSize: 17 }}>Book a visit</b>
          <span className="q-rsub">Alex picks a time from the link.</span>
          <TemplateBubble template={visitTemplate(unsure.length ? unsure : lines)} />
          <Button
            variant="amber"
            size="lg"
            onClick={() => {
              setVisitOpen(false);
              if (unsure.length) setDone('visit');
            }}
          >
            Send visit link
          </Button>
          <button className="q-link" autoFocus onClick={() => setVisitOpen(false)}>
            Cancel
          </button>
        </div>
      )}
      {adding && lines.find((x) => x.key === adding) && (
        <div
          className="q-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Materials"
          onKeyDown={(e) => e.key === 'Escape' && setAdding(null)}
        >
          <b style={{ fontSize: 17 }}>Materials · paid back at cost</b>
          <div className="q-mats">
            {lines
              .find((x) => x.key === adding)!
              .materials.map((m) => (
                <MatChip key={m.name} name={m.name} qty={m.qty} set={(q) => setQty(adding, m.name, q)} />
              ))}
          </div>
          {(QUICK[adding] ?? [])
            .filter((name) => !lines.find((x) => x.key === adding)!.materials.some((m) => m.name === name))
            .map((name) => (
              <button key={name} className="q-qbtn" onClick={() => setQty(adding, name, 1)}>
                <span>+ {name}</span>
                <span className="q-cost">{pence(COST[name] ?? 0)}</span>
              </button>
            ))}
          <button className="q-link">Search the full list</button>
          <Button variant="amber" autoFocus onClick={() => setAdding(null)}>
            Done
          </Button>
        </div>
      )}
      {unsureFor && (
        <div
          className="q-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="What would help?"
          onKeyDown={(e) => e.key === 'Escape' && setUnsureFor(null)}
        >
          <b style={{ fontSize: 17 }}>What would help?</b>
          <span style={{ fontSize: 13, color: 'var(--slate-300)' }}>
            One tap marks this line and moves on. You sort them all together at the end.
          </span>
          <div className="q-needpick" role="group" aria-label="What you need">
            {NEEDS.filter((n) => !lean || n !== 'a different fix').map((n) => (
              <button
                key={n}
                className={`q-npill${picked.includes(n) ? ' on' : ''}`}
                aria-pressed={picked.includes(n)}
                aria-label={`Needs ${n}`}
                autoFocus={n === NEEDS[0]}
                onClick={() => {
                  if (n === 'a different fix') {
                    setAltsFor(unsureFor);
                    setUnsureFor(null);
                    return;
                  }
                  judge(unsureFor, { kind: 'unsure', needs: picked.includes(n) ? picked : [...picked, n] });
                  setUnsureFor(null);
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {NEED_ICONS[n]!.icon}
                </svg>
                <span>{NEED_ICONS[n]!.word}</span>
              </button>
            ))}
          </div>
          <button className="q-link" onClick={() => setUnsureFor(null)}>
            Cancel
          </button>
        </div>
      )}
      {altsFor && (
        <div
          className="q-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="A different fix"
          onKeyDown={(e) => e.key === 'Escape' && setAltsFor(null)}
        >
          <b style={{ fontSize: 17 }}>A different fix</b>
          <span style={{ fontSize: 13, color: 'var(--slate-300)' }}>
            Pick the right job. It comes back to you to check, like any other line.
          </span>
          {(ALTS[altsFor] ?? []).map((alt, i) => (
            <button
              key={alt.title}
              className="q-qbtn"
              autoFocus={i === 0}
              onClick={() => {
                redraft(altsFor, alt);
                setAltsFor(null);
              }}
            >
              <span>{alt.title}</span>
              <span className="q-cost" style={{ color: 'var(--slate-300)' }}>
                about {quarterHours(alt.ai)}
              </span>
            </button>
          ))}
          <button
            className="q-qbtn"
            onClick={() => {
              judge(altsFor, { kind: 'unsure', needs: ['a different fix'] });
              setAltsFor(null);
            }}
          >
            <span>Something else · the desk sorts it</span>
          </button>
          <button className="q-link" onClick={() => setAltsFor(null)}>
            Cancel
          </button>
        </div>
      )}
      {at >= last && unsure.length > 0 ? (
        <div className="q-foot">
          {!done && (
            <>
              <span className="q-later">Your pay shows once every line is ready.</span>
              <Button variant="amber" size="lg" onClick={() => setDone(chosen)}>
                {chosen === 'message' ? 'Send message' : chosen === 'call' ? 'Call Alex' : 'Send visit link'}
              </Button>
            </>
          )}
        </div>
      ) : at >= last ? (
        <Foot lines={lines} onSend={(b) => setSentQuote(b ? 'ben' : 'alex')} />
      ) : lean ? (
        <div className="q-foot q-roundbar">
          <button
            className="q-round unsure"
            onClick={notSure}
            aria-label={`Not sure: need more info on ${current?.title ?? 'this line'}`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 9a3 3 0 1 1 4.5 2.6c-.9.5-1.5 1.2-1.5 2.2v.7M12 18v.5" />
            </svg>
          </button>
          <button
            className="q-round undo"
            aria-label="Undo: back one line"
            disabled={at === 0}
            onClick={undo}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2" />
            </svg>
          </button>
          <button
            className="q-round ok"
            aria-label={`Looks right: ${current?.title ?? 'this line'}`}
            onClick={() => current && judge(current.key, { kind: 'ok', needs: [] })}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </button>
        </div>
      ) : (
        <div className={`q-foot q-split`}>
          <button
            className="q-unsure"
            onClick={notSure}
            aria-label={`Not sure: need more info on ${current?.title ?? 'this line'}`}
          >
            <span className="q-q" aria-hidden="true">
              ?
            </span>
            Not sure
          </button>
          <Button
            variant="amber"
            size="lg"
            onClick={() => current && judge(current.key, { kind: 'ok', needs: [] })}
          >
            <span className="q-tick" aria-hidden="true">
              ✓
            </span>
            Looks right
          </Button>
        </div>
      )}
    </div>
  );
}

/** C: The customer's quote. He sees what they will read, with his handles on it; pay stays his. */
function C({ full }: { full?: boolean }) {
  const { lines, setMinutes, remove } = useLines();
  const { pay, busy, delta } = usePay(lines);
  return (
    <div className={`q-phone${full ? ' q-full' : ''}`}>
      <Head pay={pay} busy={busy} delta={delta} job="Fix tap, patch wall hole" />
      <div className="q-body">
        <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
          What the customer will see
        </span>
        <div className="q-paper">
          {lines.map((l) => (
            <div key={l.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="q-row">
                <p className="q-lt">{l.title}</p>
                <BenPill line={l} />
              </div>
              <ul className="q-list">
                {l.included.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
              <div className="q-row">
                <Stepper line={l} set={(m) => setMinutes(l.key, m)} />
                <button className="q-link" onClick={() => remove(l.key)}>
                  Remove
                </button>
              </div>
              <div className="q-mats">
                {l.materials.map((m) => (
                  <span key={m.name} className="q-pill">
                    {m.qty} × {m.name}
                  </span>
                ))}
                <button className="q-link">+ Material</button>
              </div>
              <hr
                style={{
                  border: 0,
                  borderTop: '1px solid var(--slate-200)',
                  width: '100%',
                  margin: '4px 0 0',
                }}
              />
            </div>
          ))}
          <div>
            <span className="q-sub">Not included</span>
            <ul className="q-list">
              {lines
                .flatMap((l) => l.excluded)
                .map((x) => (
                  <li key={x}>{x}</li>
                ))}
            </ul>
            <button className="q-link">Edit wording</button>
          </div>
          <button className="q-link" style={{ alignSelf: 'flex-start' }}>
            + Add work from the list
          </button>
        </div>
      </div>
      <Foot lines={lines} />
    </div>
  );
}

export function QuoteVariants() {
  const params = new URLSearchParams(location.search);
  const one = params.get('v');
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const fit = () => setScale(Math.min(1, (window.innerWidth - 32) / 1180));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  if (one === 'a' || one === 'b' || one === 'c') {
    const V = { a: A, b: B, c: C }[one];
    return (
      <>
        <style>{css}</style>
        <V full />
      </>
    );
  }
  return (
    <main className="q-page">
      <style>{css}</style>
      <h1 style={{ margin: 0, fontSize: 20 }}>Price and scope: pick one</h1>
      <p style={{ margin: 0, fontSize: 13 }}>
        Step a time two steps away to see "Goes to Ben". Pay moves by a stand-in amount here.
      </p>
      <div className="q-grid" style={{ zoom: scale }}>
        <section className="q-col">
          <h2>A · Compact list</h2>
          <p className="q-why">All lines on one screen. Tap a line for materials and scope.</p>
          <A />
        </section>
        <section className="q-col">
          <h2>B · One line at a time</h2>
          <p className="q-why">A big stepper per line, then a summary to send.</p>
          <B />
        </section>
        <section className="q-col">
          <h2>C · The customer's quote</h2>
          <p className="q-why">He edits the quote the customer will read. Pay stays his.</p>
          <C />
        </section>
      </div>
      <p style={{ fontSize: 12, color: 'var(--slate-600)', margin: 0 }}>
        Catalogue for "Add work": {CATALOGUE.join(', ')}.
      </p>
    </main>
  );
}

// ---------------------------------------------------------------- test scenarios (preview only)

/**
 * Invented jobs that stress the line pages in different combinations, so it can be seen where
 * everything sits: photo count and shape, long words, many materials, many lines, no photos, no
 * other fixes, an install, a multi-day job. `?s=quote&v=b&sc=<id>` plays one; `?s=scenarios` lists
 * them. Nothing here is a real person or job.
 */
interface Scenario {
  id: string;
  name: string;
  tests: string;
  lines: Line[];
  media: Record<string, Media[]>;
  alts?: Record<string, Alt[]>;
  fixWords?: Record<string, string>;
  evidence?: Record<string, number>;
  asks?: { text: string; line: string | null; msg: number }[];
}
const line = (l: Partial<Line> & Pick<Line, 'key' | 'title'>): Line => ({
  ai: 60,
  step: 15,
  minutes: l.ai ?? 60,
  materials: [],
  included: [],
  steps: ['Look at it', 'Do the work', 'Tidy up'],
  assumptions: [],
  excluded: [],
  peers: null,
  ...l,
});
const ph = (src: string, alt: string): Media => ({ src, alt });

export const SCENARIOS: Scenario[] = [
  {
    id: 'one',
    name: 'One small line',
    tests: 'One line, one photo, one assumption, one material, no other fix to choose',
    lines: [
      line({
        key: 'hinge',
        title: 'Tighten a loose cupboard hinge',
        ai: 30,
        assumptions: ['The hinge is not cracked'],
        materials: [{ name: 'Hinge screws, pack of 8', qty: 1 }],
      }),
    ],
    media: { hinge: [ph(holePhoto, 'The cupboard door')] },
    evidence: { 'The hinge is not cracked': 0 },
  },
  {
    id: 'nophoto',
    name: 'No photos at all',
    tests: 'A line with no photos: the empty card, and every assumption amber',
    lines: [
      line({
        key: 'gate',
        title: 'Fix the back gate latch',
        ai: 45,
        assumptions: [
          'The latch fits the gate post',
          'The gate is not dropped on its hinges',
          'A standard thumb latch',
        ],
        materials: [{ name: 'Thumb latch, galvanised', qty: 1 }],
      }),
    ],
    media: { gate: [] },
  },
  {
    id: 'shapes',
    name: 'Photos of every shape',
    tests: 'Portrait, very wide, square and landscape photos, and a video, on one line',
    lines: [
      line({
        key: 'tap',
        title: 'Fix the dripping kitchen tap',
        assumptions: ['Isolation valve under the sink works', 'Takes a standard 35mm cartridge'],
        materials: [{ name: '35mm ceramic tap cartridge', qty: 1 }],
      }),
    ],
    media: {
      tap: [
        ph(tapTall, 'Portrait: the tap from above'),
        ph(tapWide, 'Very wide: the worktop'),
        ph(tapPhoto, 'Nearly square: the tap'),
        ph(holePhoto, 'Landscape: the wall'),
        { src: mouldPhoto, alt: 'Video under the sink, 6 seconds', clip: groutPan, length: '0:06' },
      ],
    },
    evidence: { 'Isolation valve under the sink works': 4, 'Takes a standard 35mm cartridge': 0 },
  },
  {
    id: 'many',
    name: 'Seven photos and two videos',
    tests: 'The bars across the top with many photos, stepping through by taps',
    lines: [
      line({
        key: 'bath',
        title: 'Regrout the bath surround',
        ai: 180,
        step: 30,
        assumptions: ['Tiles are sound, none loose', 'No mould behind the tiles'],
        materials: [{ name: 'Grout, white, 5kg', qty: 1 }],
      }),
    ],
    media: {
      bath: [
        ph(mouldPhoto, 'The grout by the taps'),
        { src: mouldPhoto, alt: 'Video along the bath, 6 seconds', clip: groutPan, length: '0:06' },
        ph(tapTall, 'The corner'),
        ph(holePhoto, 'The end wall'),
        ph(tapWide, 'The whole bath'),
        { src: mouldPhoto, alt: 'Video of the shower end, 6 seconds', clip: groutPan, length: '0:06' },
        ph(mouldPhoto, 'Close up'),
      ],
    },
    evidence: { 'Tiles are sound, none loose': 0 },
  },
  {
    id: 'long',
    name: 'Long words everywhere',
    tests: 'A two-line title, four long assumptions, six materials with quantities',
    lines: [
      line({
        key: 'kitchen',
        title: 'Refit the kitchen wall cupboards and re-hang the doors so they close flush',
        ai: 240,
        step: 30,
        assumptions: [
          'The wall behind the cupboards is solid brick, not plasterboard on studs',
          'The existing cupboard rails are level and can be reused',
          'No pipes or cables run where the new fixings go',
          'All six doors and their hinges are on site and undamaged',
        ],
        materials: [
          { name: 'Heavy-duty wall plugs and screws, pack of 50', qty: 2 },
          { name: 'Soft-close hinges', qty: 12 },
          { name: 'Cupboard hanging rail, 1.2m', qty: 2 },
          { name: 'Shims, assorted', qty: 1 },
          { name: 'Wood filler, 250ml', qty: 1 },
          { name: 'Sealant, white', qty: 1 },
        ],
      }),
    ],
    media: { kitchen: [ph(tapWide, 'The cupboards'), ph(holePhoto, 'Where the rail was')] },
    evidence: { 'The existing cupboard rails are level and can be reused': 1 },
  },
  {
    id: 'oddjobs',
    name: 'An odd-jobs list',
    tests: 'Seven short lines: the page dots, swiping through many, the quote at the end',
    lines: [
      line({ key: 'p1', title: 'Hang two pictures', ai: 30, assumptions: ['Plasterboard wall'] }),
      line({ key: 'p2', title: 'Put up a curtain pole', ai: 45, assumptions: ['Pole and brackets on site'] }),
      line({ key: 'p3', title: 'Ease a sticking bathroom door', ai: 30 }),
      line({
        key: 'p4',
        title: 'Reseal round the bath',
        ai: 60,
        materials: [{ name: 'Sanitary sealant', qty: 1 }],
      }),
      line({ key: 'p5', title: 'Tighten a wobbly banister', ai: 30 }),
      line({
        key: 'p6',
        title: 'Stop the overflow dripping',
        ai: 45,
        materials: [{ name: 'Ballcock valve', qty: 1 }],
      }),
      line({ key: 'p7', title: 'Fix the loft hatch catch', ai: 15 }),
    ],
    media: {
      p1: [ph(holePhoto, 'The wall')],
      p2: [ph(tapWide, 'The window')],
      p3: [ph(tapTall, 'The door')],
      p4: [ph(mouldPhoto, 'The bath')],
      p5: [ph(tapPhoto, 'The banister')],
      p6: [ph(tapPhoto, 'The cistern')],
      p7: [],
    },
    evidence: { 'Plasterboard wall': 0, 'Pole and brackets on site': 0 },
  },
  {
    id: 'install',
    name: 'An install, customer supplies the item',
    tests: 'No materials to buy, an item assumption, install alternatives',
    lines: [
      line({
        key: 'tv',
        title: 'Mount a 55-inch TV on the wall',
        ai: 90,
        assumptions: [
          'TV and bracket are there on the day',
          'Chimney breast is brick',
          'A socket within a metre',
        ],
        materials: [],
      }),
    ],
    media: { tv: [ph(tapWide, 'The chimney breast'), ph(holePhoto, 'The bracket box')] },
    alts: {
      tv: [
        {
          title: 'Mount the TV and hide the cables in trunking',
          ai: 120,
          step: 15,
          steps: ['Mount', 'Fit trunking', 'Tidy'],
          assumptions: ['TV and bracket are there on the day', 'Chimney breast is brick'],
          materials: [{ name: 'Cable trunking, white, 2m', qty: 1 }],
          excluded: ['Moving the socket'],
          included: [],
        },
      ],
    },
    fixWords: {
      'Mount a 55-inch TV on the wall': 'Mount only',
      'Mount the TV and hide the cables in trunking': 'Mount + trunking',
    },
    evidence: { 'Chimney breast is brick': 0, 'TV and bracket are there on the day': 1 },
  },
  {
    id: 'multiday',
    name: 'A two-day job',
    tests: 'Lines measured in days and half days, big time steps',
    lines: [
      line({
        key: 'strip',
        title: 'Strip the old worktop',
        ai: 240,
        step: 60,
        assumptions: ['The sink comes out cleanly'],
        materials: [],
      }),
      line({
        key: 'fit',
        title: 'Cut, fit and join the new worktop',
        ai: 480,
        step: 60,
        assumptions: ['Worktop delivered before day one', 'Cabinets are level'],
        materials: [
          { name: 'Worktop joining bolts', qty: 3 },
          { name: 'Silicone, clear', qty: 2 },
        ],
      }),
    ],
    media: { strip: [ph(tapWide, 'The old worktop')], fit: [ph(tapPhoto, 'The corner')] },
    evidence: { 'The sink comes out cleanly': 0 },
  },
];

/** The scenario this page is playing, swapped in before the first render. */
const playing = SCENARIOS.find((x) => x.id === new URLSearchParams(window.location.search).get('sc'));
if (playing) {
  START.splice(0, START.length, ...playing.lines);
  for (const k of Object.keys(MEDIA)) delete MEDIA[k];
  Object.assign(MEDIA, playing.media);
  for (const k of Object.keys(ALTS)) delete ALTS[k];
  Object.assign(ALTS, playing.alts ?? {});
  Object.assign(FIX_WORDS, playing.fixWords ?? {});
  Object.assign(EVIDENCE, playing.evidence ?? {});
  ASKS.splice(0, ASKS.length, ...(playing.asks ?? []));
}

/** Every test scenario, one tap each. `?s=scenarios`. */
export function ScenarioIndex() {
  return (
    <div className="q-phone q-full" style={{ overflowY: 'auto' }}>
      <style>{css}</style>
      <div className="q-content" style={{ gap: 8 }}>
        <h1 style={{ margin: '4px 0', fontSize: 24, fontWeight: 800 }}>Test scenarios</h1>
        <p className="q-rsub" style={{ fontSize: 14 }}>
          Invented jobs that stress the quote pages. Each opens the same screens with its own lines.
        </p>
        <a
          className="q-gl"
          href="/__variants?s=quote&v=b"
          style={{ textDecoration: 'none', color: 'inherit' }}
        >
          <b>The usual: tap and wall</b>
          <span className="q-needs">Two lines, a video, a request not on the quote</span>
        </a>
        {SCENARIOS.map((x) => (
          <a
            key={x.id}
            className="q-gl"
            href={`/__variants?s=quote&v=b&sc=${x.id}`}
            style={{ textDecoration: 'none', color: 'inherit' }}
          >
            <b>{x.name}</b>
            <span className="q-needs">{x.tests}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
