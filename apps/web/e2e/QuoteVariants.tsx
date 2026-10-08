/**
 * Preview only, at /__variants?s=quote: layouts for the handyman's price and scope check, after he
 * accepts. Invented data; pay moves by a stand-in rate per step so the layouts can be felt, the real
 * screen asks the engine (handymanQuotePreview). Not shipped.
 */
import { Button } from '@handy-os/ui';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import mouldPhoto from './media/mould-on-grout.jpg';
import groutPan from './media/grout-pan.mp4';
import { AutoVideo } from './OfferVariants';
import holePhoto from './media/hole-in-wall.png';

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
    assumptions: ['The isolation valve under the sink works', 'The tap takes a standard 35mm cartridge'],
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
    assumptions: [
      'No pipes or cables behind the hole',
      'The hole is no bigger than a fist',
      'The wall is plasterboard, not lath and plaster',
    ],
    excluded: ['Painting'],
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
const MEDIA: Record<string, Media[]> = {
  tap: [
    { src: tapPhoto, alt: 'The tap, dripping at the base' },
    { src: mouldPhoto, alt: 'Video under the sink, 6 seconds', clip: groutPan, length: '0:06' },
    { src: mouldPhoto, alt: 'The isolation valve' },
    { src: tapPhoto, alt: 'The tap from the side' },
  ],
  wall: [{ src: holePhoto, alt: 'The hole in the hallway wall' }],
};
const BASE = 8800;
const PER_STEP = 750;
const QUICK: Record<string, string[]> = {
  tap: ['PTFE tape, 12m roll', 'Tap washers, pack of 10', 'Flexible tap connector'],
  wall: ['Easy-sand filler, 1kg', 'Jointing tape, 20m', 'Plasterboard screws, 100'],
};
/** What each material is paid back at: the list cost, never the customer's marked-up price. */
const COST: Record<string, number> = {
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
  const target = BASE + lines.reduce((sum, l) => sum + stepsOff(l) * PER_STEP, 0);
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
.q-grid5{display:flex;width:100%;justify-content:space-between}
.q-g{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:11px;color:var(--slate-400)}
.q-g i{width:12px;height:12px;border-radius:50%;background:var(--slate-700);border:2px solid var(--slate-600)}
.q-g.ben i{border-style:dashed;background:none}
.q-pace{font-size:20px;line-height:22px;height:22px;filter:grayscale(1);opacity:.55}
.q-g.on .q-pace{filter:none;opacity:1}
.q-g.on i{background:var(--amber-400);border-color:var(--amber-400);width:16px;height:16px}
.q-g.on span{color:var(--white);font-weight:700}
.q-link[disabled]{opacity:.35;cursor:default}
.q-paper .q-tap{min-height:44px}
.q-paper .q-tap:focus-visible{outline:3px solid var(--navy)}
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
.q-g .q-gmid{font-size:14px;font-weight:700;color:var(--slate-200)}
.q-g.on .q-gmid{color:var(--white)}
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
.q-pinned .q-time{font-size:26px;width:128px;min-width:128px}
.q-pinned .q-ai{width:128px;overflow:hidden;text-overflow:ellipsis}
.q-pinned{flex:none;display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 18px 8px;border-top:1px solid var(--slate-800)}
.q-one{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:22px}
.q-empty{display:flex;align-items:center;justify-content:center;background:var(--slate-800);color:var(--slate-400);font-size:14px}
.q-matrow{width:100%;min-height:44px;display:flex;align-items:center;gap:10px;background:none;border:0;border-top:1px solid var(--slate-800);padding:6px 0 0;color:var(--white);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.q-matrow span:nth-child(2){flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--slate-200)}
.q-matrow b{color:var(--amber-400);text-decoration:underline}
.q-matrow:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.q-dots{display:flex;gap:6px;justify-content:center}
.q-dots i{width:8px;height:8px;border-radius:50%;background:var(--slate-600)}.q-dots i.on{background:var(--amber-400)}
`;

function Stepper({ line, set }: { line: Line; set: (m: number) => void }) {
  return (
    <div className="q-step">
      <button
        aria-label={`Less time on ${line.title}`}
        disabled={line.minutes - line.step <= 0}
        onClick={() => set(line.minutes - line.step)}
      >
        −
      </button>
      <div>
        <div className="q-time" aria-live="polite">
          {label(line.minutes)}
        </div>
        <div className="q-ai" style={{ textAlign: 'center' }}>
          {line.peers ? (
            <b className="q-popular">
              {line.minutes === line.ai ? 'Most popular' : `Most popular: ${label(line.ai)}`}
            </b>
          ) : (
            `Usually takes ${label(line.ai)}`
          )}
        </div>
      </div>
      <button aria-label={`More time on ${line.title}`} onClick={() => set(line.minutes + line.step)}>
        +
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

function Foot({ lines, pay }: { lines: Line[]; pay?: ReactNode }) {
  const ben = lines.some(toBen);
  return (
    <div className="q-foot">
      {pay}
      <Button variant="amber" size="lg">
        {ben ? 'Send to Ben first' : 'Send quote'}
      </Button>
      <button className="q-link">Ask Ben</button>
    </div>
  );
}

/** His pay, slim, above the button: it moves as he steps. */
function PayBar({
  pay,
  busy,
  delta,
  materials,
}: {
  pay: number;
  busy: boolean;
  delta: number;
  materials: number;
}) {
  return (
    <div className="q-paybar" aria-live="polite">
      <span>Your pay</span>
      <b>{pounds(pay)}</b>
      {materials > 0 && <span className="q-matsum">+ {pence(materials)} materials back</span>}
      {delta !== 0 && (
        <span className="q-delta">
          {delta > 0 ? '+' : '−'}
          {pounds(Math.abs(delta))}
          {busy ? ' …' : ''}
        </span>
      )}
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
  return { lines, setMinutes, remove, setQty };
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

/** Where his time sits: the steps he may take himself, and beyond them Ben. */
function StepGrid({ line }: { line: Line }) {
  const off = stepsOff(line);
  const marks = [-2, -1, 0, 1, 2];
  return (
    <div
      className="q-grid5"
      role="img"
      aria-label={
        off === 0
          ? 'The usual time'
          : `${Math.abs(off)} ${Math.abs(off) === 1 ? 'step' : 'steps'} ${off > 0 ? 'over' : 'under'} the usual time${toBen(line) ? ', goes to Ben' : ''}`
      }
    >
      {marks.map((m) => (
        <div
          key={m}
          className={`q-g${Math.abs(m) > 1 ? ' ben' : ''}${Math.round(off) === m || (m === 2 && off > 2) || (m === -2 && off < -2) ? ' on' : ''}`}
        >
          <i />
          <span className={m === 0 ? 'q-gmid' : undefined}>{label(line.ai + m * line.step)}</span>
          {Math.abs(m) > 1 && (
            <b className="q-pace" aria-hidden="true">
              {m < 0 ? '🐇' : '🐢'}
            </b>
          )}
        </div>
      ))}
    </div>
  );
}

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
function Mosaic({ items, title, open }: { items: Media[]; title: string; open: (i: number) => void }) {
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  if (!items.length)
    return (
      <div className="q-mosaic q-m1 q-empty" role="note">
        No photos for this line
      </div>
    );
  return (
    <div
      className={`q-mosaic q-m${shown.length}`}
      role="list"
      aria-label={`${items.length} customer photos and videos of ${title}`}
    >
      {shown.map((m, i) => (
        <div key={i} role="listitem" className={`q-tile${i === 0 ? ' lead' : ''}`}>
          {i === 0 && m.clip ? (
            <AutoVideo clip={m.clip} poster={m.src} label={m.alt} />
          ) : (
            <img src={m.src} alt="" />
          )}
          <button
            className="q-tileopen"
            onClick={() => open(i)}
            aria-label={`Open ${m.alt}, ${i + 1} of ${items.length}`}
          />
          {m.clip && <span className="q-len">▶ {m.length}</span>}
          {i === shown.length - 1 && more > 0 && (
            <span className="q-more-n" aria-hidden="true">
              +{more}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** Full screen, swiped through the line's media; nothing here competes with the line swipe. */
function Viewer({ items, start, close }: { items: Media[]; start: number; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(start);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTo({ left: start * el.clientWidth, behavior: 'instant' });
  }, [start]);
  return (
    <div
      className="q-viewer"
      role="dialog"
      aria-modal="true"
      aria-label="Customer photos and video"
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
                autoPlay={i === at}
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

/** A list held to a fixed number of rows, so every line page keeps the same shape. */
function Capped({
  title,
  items,
  max,
  ordered,
  action,
}: {
  title: string;
  items: string[];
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

/** Where an ask stands on the line, in words. */
function AskPill({ ask }: { ask?: { what: string; replied: boolean } }) {
  if (!ask) return null;
  if (ask.what === 'call') return <span className="q-pill">Called</span>;
  return <span className="q-pill ask">{ask.replied ? 'Replied' : 'Waiting on customer'}</span>;
}

/** B: One line at a time, swiped like the offer's photos. Photo, what is included, a big stepper. */
function B({ full }: { full?: boolean }) {
  const { lines, setMinutes, remove, setQty } = useLines();
  const { pay, busy } = usePay(lines);
  const [at, setAt] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ key: string; i: number } | null>(null);
  const [asks, setAsks] = useState<Record<string, { what: string; replied: boolean }>>({});
  const ask = (key: string, what: string) => {
    setAsks((all) => ({ ...all, [key]: { what, replied: false } }));
    setAsking(null);
  };
  const waiting = Object.values(asks).some((a) => !a.replied && a.what !== 'call');
  const track = useRef<HTMLDivElement>(null);
  const last = lines.length;
  const go = (n: number) => {
    const el = track.current;
    const to = Math.max(0, Math.min(last, n));
    if (el) el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' });
    setAt(to);
  };
  return (
    <div className={`q-phone${full ? ' q-full' : ''}`}>
      <div className="q-dots" aria-hidden="true" style={{ padding: '16px 0 0' }}>
        {[...lines, null].map((_, i) => (
          <i key={i} className={i === at ? 'on' : ''} />
        ))}
      </div>
      <div
        ref={track}
        className="q-track"
        aria-label="Quote lines, swipe to move between them"
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
      >
        {lines.map((l, i) => (
          <section
            key={l.key}
            className="q-slide q-frame"
            aria-label={`Line ${i + 1} of ${lines.length}: ${l.title}`}
          >
            <div className="q-content">
              <div className="q-row">
                <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                  Line {i + 1} of {lines.length}
                </span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <AskPill ask={asks[l.key]} />
                  <BenPill line={l} />
                </span>
              </div>
              <p className="q-lt q-one" title={l.title}>
                {l.title}
              </p>
              <Mosaic
                items={MEDIA[l.key] ?? []}
                title={l.title}
                open={(n) => setViewing({ key: l.key, i: n })}
              />
              {asks[l.key] && !asks[l.key]!.replied && asks[l.key]!.what !== 'call' && (
                <div className="q-row">
                  <span style={{ fontSize: 13, color: 'var(--slate-300)' }}>
                    Asked for {asks[l.key]!.what}. It shows here when they reply.
                  </span>
                  <button
                    className="q-link"
                    style={{ flex: 'none' }}
                    onClick={() => setAsks((all) => ({ ...all, [l.key]: { ...all[l.key]!, replied: true } }))}
                  >
                    Preview reply
                  </button>
                </div>
              )}
              {asks[l.key]?.replied && (
                <span className="q-sub" style={{ color: 'var(--amber-400)' }}>
                  The customer replied: see the photos
                </span>
              )}
              <Capped title="Steps" items={l.steps} max={4} ordered />
              <Capped
                title="Assumes"
                items={l.assumptions}
                max={2}
                action={
                  <button className="q-link" aria-label={`Edit the assumptions for ${l.title}`}>
                    Edit
                  </button>
                }
              />
              <div className="q-row">
                <button className="q-link" disabled={i === 0} onClick={() => go(i - 1)}>
                  Back
                </button>
                <button className="q-link" onClick={() => remove(l.key)}>
                  Not needed? Remove
                </button>
              </div>
            </div>
            <div className="q-pinned">
              <Stepper line={l} set={(m) => setMinutes(l.key, m)} />
              <StepGrid line={l} />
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
                <b>Change</b>
              </button>
            </div>
          </section>
        ))}
        <section className="q-body q-slide" aria-label="Review and send">
          <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
            What the customer will see
          </span>
          <div className="q-paper">
            {lines.map((x, i) => (
              <button
                key={x.key}
                className="q-tap q-row"
                onClick={() => go(i)}
                aria-label={`Change ${x.title}`}
              >
                <span style={{ fontWeight: 700 }}>{x.title}</span>
                <span className="q-pill">
                  {label(x.minutes)}
                  {toBen(x) ? ' · Ben' : ''}
                  {asks[x.key] && !asks[x.key]!.replied && asks[x.key]!.what !== 'call' ? ' · waiting' : ''}
                </span>
              </button>
            ))}
            <div>
              <span className="q-sub">Not included</span>
              <ul className="q-list">
                {lines
                  .flatMap((x) => x.excluded)
                  .map((x) => (
                    <li key={x}>{x}</li>
                  ))}
              </ul>
            </div>
          </div>
          <button className="q-link" style={{ alignSelf: 'flex-start' }}>
            + Add work from the list
          </button>
        </section>
      </div>
      {viewing && (
        <Viewer items={MEDIA[viewing.key] ?? []} start={viewing.i} close={() => setViewing(null)} />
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
      {asking && (
        <div
          className="q-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Need more info"
          onKeyDown={(e) => e.key === 'Escape' && setAsking(null)}
        >
          <b style={{ fontSize: 17 }}>Need more info?</b>
          <span style={{ fontSize: 13, color: 'var(--slate-300)' }}>
            The desk asks the customer once, in its own words.
          </span>
          <button autoFocus className="q-qbtn" onClick={() => ask(asking, 'a photo')}>
            Ask for a photo
          </button>
          <button className="q-qbtn" onClick={() => ask(asking, 'a short video')}>
            Ask for a short video
          </button>
          <button className="q-qbtn" onClick={() => ask(asking, 'measurements')}>
            Ask for measurements
          </button>
          <button className="q-qbtn" onClick={() => ask(asking, 'call')}>
            Call the customer · Handy number
          </button>
          <button className="q-qbtn" onClick={() => ask(asking, 'a visit')}>
            Needs a visit first · goes to Ben
          </button>
          <button className="q-qbtn" onClick={() => ask(asking, 'a note to Ben')}>
            Something else · note to Ben
          </button>
          <button className="q-link" onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      )}
      {at >= last && waiting ? (
        <div className="q-foot">
          <PayBar pay={pay} busy={busy} delta={0} materials={materialsOf(lines)} />
          <Button variant="amber" size="lg" disabled>
            Waiting on the customer
          </Button>
          <button className="q-link">Send without it</button>
        </div>
      ) : at >= last ? (
        <Foot lines={lines} pay={<PayBar pay={pay} busy={busy} delta={0} materials={materialsOf(lines)} />} />
      ) : (
        <div className="q-foot q-split">
          <button
            className="q-unsure"
            onClick={() => lines[at] && setAsking(lines[at]!.key)}
            aria-label={`Not sure: need more info on ${lines[at]?.title ?? 'this line'}`}
          >
            <span className="q-q" aria-hidden="true">
              ?
            </span>
            Not sure
          </button>
          <Button variant="amber" size="lg" onClick={() => go(at + 1)}>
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
