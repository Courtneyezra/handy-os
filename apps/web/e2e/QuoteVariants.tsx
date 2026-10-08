/**
 * Preview only, at /__variants?s=quote: layouts for the handyman's price and scope check, after he
 * accepts. Invented data; pay moves by a stand-in rate per step so the layouts can be felt, the real
 * screen asks the engine (handymanQuotePreview). Not shipped.
 */
import { Button } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import holePhoto from './media/hole-in-wall.png';

interface Line {
  key: string;
  title: string;
  ai: number;
  step: number;
  minutes: number;
  materials: { name: string; qty: number }[];
  included: string[];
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
    excluded: ['Painting'],
    peers: null,
  },
];
const PHOTO: Record<string, string> = { tap: tapPhoto, wall: holePhoto };
const BASE = 8800;
const PER_STEP = 750;
const QUICK: Record<string, string[]> = {
  tap: ['PTFE tape, 12m roll', 'Tap washers, pack of 10', 'Flexible tap connector'],
  wall: ['Easy-sand filler, 1kg', 'Jointing tape, 20m', 'Plasterboard screws, 100'],
};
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
          {line.peers
            ? line.minutes === line.ai
              ? 'Most handymen take this'
              : `Most handymen take ${label(line.ai)}`
            : `Usually takes ${label(line.ai)}`}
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

function Foot({ lines }: { lines: Line[] }) {
  const ben = lines.some(toBen);
  return (
    <div className="q-foot">
      <Button variant="amber" size="lg">
        {ben ? 'Send to Ben first' : 'Send quote'}
      </Button>
      <button className="q-link">Ask Ben</button>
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
          <span>
            {m === 0
              ? `${line.peers ? 'Most' : 'Usual'} · ${label(line.ai)}`
              : label(line.ai + m * line.step)}
          </span>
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
      </span>
      <button aria-label={`One more ${name}`} onClick={() => set(qty + 1)}>
        +
      </button>
    </div>
  );
}

/** B: One line at a time, swiped like the offer's photos. Photo, what is included, a big stepper. */
function B({ full }: { full?: boolean }) {
  const { lines, setMinutes, remove, setQty } = useLines();
  const { pay, busy, delta } = usePay(lines);
  const [at, setAt] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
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
      <Head pay={pay} busy={busy} delta={delta} job="Fix tap, patch wall hole" />
      <div className="q-dots" aria-hidden="true" style={{ padding: '10px 0 0' }}>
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
            className="q-body q-slide"
            aria-label={`Line ${i + 1} of ${lines.length}: ${l.title}`}
          >
            <div className="q-row">
              <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
                Line {i + 1} of {lines.length}
              </span>
              <BenPill line={l} />
            </div>
            <p className="q-lt" style={{ fontSize: 22 }}>
              {l.title}
            </p>
            <img className="q-photo" src={PHOTO[l.key]} alt={`Customer photo: ${l.title}`} />
            <ul className="q-list">
              {l.included.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
            <div className="q-big">
              <Stepper line={l} set={(m) => setMinutes(l.key, m)} />
              <StepGrid line={l} />
            </div>
            <span className="q-sub" style={{ color: 'var(--slate-400)' }}>
              Materials · paid back to you
            </span>
            <div className="q-mats">
              {l.materials.map((m) => (
                <MatChip key={m.name} name={m.name} qty={m.qty} set={(q) => setQty(l.key, m.name, q)} />
              ))}
              <button
                className="q-link"
                aria-expanded={adding === l.key}
                onClick={() => setAdding(adding === l.key ? null : l.key)}
              >
                + Add
              </button>
            </div>
            {adding === l.key && (
              <div className="q-quick" role="group" aria-label={`Add a material to ${l.title}`}>
                {(QUICK[l.key] ?? [])
                  .filter((name) => !l.materials.some((m) => m.name === name))
                  .map((name) => (
                    <button key={name} className="q-qbtn" onClick={() => setQty(l.key, name, 1)}>
                      + {name}
                    </button>
                  ))}
                <button className="q-link">Search the full list</button>
              </div>
            )}
            <div className="q-row">
              <button className="q-link" disabled={i === 0} onClick={() => go(i - 1)}>
                Back
              </button>
              <button className="q-link" onClick={() => remove(l.key)}>
                Not needed? Remove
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
      {at >= last ? (
        <Foot lines={lines} />
      ) : (
        <div className="q-foot">
          <Button variant="amber" size="lg" onClick={() => go(at + 1)}>
            {at === last - 1 ? 'Looks right · review' : 'Looks right · next line'}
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
