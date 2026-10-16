/**
 * Preview only, at /__variants: three layouts for the handyman's offer, side by side, plus the
 * heads-up banner. Invented data and the repository's free-licence test photos. Not shipped.
 */
import { Button, OfferClock } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import tap from './media/dripping-tap.jpg';
import hole from './media/hole-in-wall.png';
import mould from './media/mould-on-grout.jpg';
import groutPan from './media/grout-pan.mp4';

const MEDIA = [
  { src: tap, alt: 'Customer photo: the dripping tap', video: null, clip: null },
  { src: mould, alt: 'Customer video: the shower grout, 6 seconds', video: '0:06', clip: groutPan },
  { src: hole, alt: 'Customer photo: the hole in the wall', video: null, clip: null },
];
const JOB = 'Fix tap, patch wall hole';
/** The AI's marks on each photo: where the finding is (per cent of the picture) and a short label. Invented. */
const MARKS: { x: number; y: number; r: number; label: string; line: string }[][] = [
  [
    { x: 49, y: 70, r: 10, label: 'Drip at base', line: 'Tap' },
    { x: 42, y: 30, r: 8, label: 'Single-lever mixer', line: 'Tap' },
  ],
  [],
  [{ x: 50, y: 47, r: 18, label: 'Hole, fist-sized', line: 'Wall' }],
];

const css = `
.v-page{display:flex;flex-direction:column;gap:20px;padding:16px;background:var(--slate-100);min-height:100vh}
.v-ctl{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.v-grid{display:flex;flex-wrap:nowrap;gap:24px;align-items:flex-start;transform-origin:top left}
.v-ringonly{flex-direction:column;align-items:center;gap:2px}
.v-ringonly > div{display:none}
.v-pricerow{display:flex;align-items:center;justify-content:space-between;gap:10px}
.v-clockbox{flex:none;display:flex;flex-direction:column;align-items:center;gap:0}
.v-clocksm svg{width:72px;height:72px}
.v-clocksm .arc{stroke:var(--amber-400)}
.v-clocksm text{fill:var(--white)}
.v-ringcap{font-size:12px;font-weight:600;text-align:center;opacity:.8}
.v-det summary::after{content:'+';margin-left:8px}
.v-det[open] summary::after{content:'-'}
.v-col{display:flex;flex-direction:column;gap:8px;width:360px;max-width:100%}
.v-col h2{font-size:15px;margin:0}
.v-col p.v-why{font-size:12px;color:var(--slate-600);margin:0}
.v-phone{position:relative;width:360px;max-width:100%;height:700px;border-radius:32px;overflow:hidden;border:6px solid var(--slate-900);background:var(--slate-50);display:flex;flex-direction:column}
.v-card{flex:1;display:flex;flex-direction:column;gap:14px;padding:18px 18px 0;overflow:auto}
.v-dark{background:var(--slate-900);color:var(--white)}
.v-pay{font-size:64px;font-weight:800;line-height:1;letter-spacing:-1px;color:var(--amber-400)}
.v-est{display:block;font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--slate-100);margin-bottom:4px}
.v-range{display:flex;align-items:center;gap:6px;margin-top:8px;width:150px;font-size:11px;color:var(--slate-400)}
.v-range i{font-style:normal}
.v-range b{position:relative;flex:1;height:2px;border-radius:var(--radius-bar);background:var(--slate-600)}
.v-range u{position:absolute;top:50%;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:var(--amber-400)}
.v-light .v-pay{color:var(--slate-900)}
.v-title{font-size:20px;font-weight:700;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v-chips{display:flex;gap:8px;flex-wrap:wrap}
.v-chip{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:4px 12px;border-radius:var(--radius-pill);font-size:14px;font-weight:600;background:var(--slate-800);color:var(--white)}
.v-light .v-chip{background:var(--white);color:var(--slate-900);border:1px solid var(--slate-200)}
.v-chip svg{width:16px;height:16px;flex:none}
.v-mat{font-size:12px;font-weight:600;padding:3px 10px;border-radius:var(--radius-pill);background:none;border:1px solid var(--slate-600);color:var(--slate-300);align-self:flex-start}
.v-strip{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;margin:0 -18px;padding:0 18px}
.v-th{position:relative;flex:none;width:112px;height:112px;border-radius:var(--radius-inset);overflow:hidden;scroll-snap-align:start;border:0;padding:0;background:var(--slate-700);cursor:pointer}
.v-th img{width:100%;height:100%;object-fit:cover;display:block}
.v-play{position:absolute;inset:auto 6px 6px auto;background:var(--slate-900);color:var(--white);font-size:11px;font-weight:700;border-radius:var(--radius-pill);padding:2px 8px}
.v-th:focus-visible,.v-link:focus-visible,.v-sum:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.v-light .v-th:focus-visible,.v-light .v-link:focus-visible,.v-light .v-sum:focus-visible{outline-color:var(--navy)}
.v-foot{display:flex;flex-direction:column;align-items:center;gap:2px;padding:12px 18px 16px}
.v-foot .hs-btn{width:100%;min-height:60px;font-size:20px}
.v-link{min-height:44px;min-width:88px;background:none;border:0;color:inherit;font:inherit;font-size:14px;text-decoration:underline;opacity:.8;cursor:pointer}
.v-det summary{min-height:44px;display:flex;align-items:center;font-weight:600;font-size:14px;cursor:pointer}
.v-det ul{margin:0;padding-left:18px;font-size:14px}
.v-bar{height:8px;border-radius:var(--radius-bar);background:var(--slate-200);overflow:hidden}
.v-bar i{display:block;height:100%;background:var(--amber)}
.v-row{display:flex;justify-content:space-between;align-items:center;gap:12px}
.v-hero{position:relative;height:260px;flex:none;background:var(--slate-800);overflow:hidden}
.v-hero img{width:100%;height:100%;object-fit:cover;display:block}
.v-hero .v-count{position:absolute;right:12px;top:12px;background:var(--slate-900);color:var(--white);font-size:12px;font-weight:700;padding:4px 10px;border-radius:var(--radius-pill)}
.v-hero .v-ring{position:absolute;left:12px;top:12px;background:var(--slate-900);border-radius:var(--radius-inset);padding:6px 10px;color:var(--white);font-weight:700;font-size:14px}
.v-hero .v-ring.v-timer{display:inline-flex;align-items:center;gap:6px;background:var(--amber-400);color:var(--slate-900);font-size:16px;font-weight:800;padding:7px 12px;border-radius:var(--radius-pill)}
.v-timer svg{width:18px;height:18px;fill:none;stroke:var(--slate-900);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.v-sheet{position:absolute;left:0;right:0;bottom:0;background:var(--slate-900);color:var(--white);border-radius:20px 20px 0 0;padding:14px 18px 18px;display:flex;flex-direction:column;gap:10px}
.v-full{width:100%;height:100dvh;border:0;border-radius:0}
.v-swipe{display:flex;width:100%;height:100%;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none}
.v-slide{position:relative;flex:none;width:100%;height:100%;scroll-snap-align:start;border:0;padding:0;background:var(--slate-800);cursor:pointer}
.v-slide img,.v-slide video{position:relative;width:100%;height:100%;object-fit:contain;display:block}
.v-slide .v-blur{position:absolute;inset:0;object-fit:cover;filter:blur(18px) brightness(.5);transform:scale(1.15)}
.v-open{position:absolute;inset:0;width:100%;height:100%;background:none;border:0;padding:0;cursor:zoom-in}
.v-open:focus-visible{outline:3px solid var(--amber-400);outline-offset:-3px}
.v-vidbtn{position:absolute;right:12px;bottom:14px;z-index:2;min-width:64px;min-height:44px;padding:0 14px;border-radius:var(--radius-pill);border:0;background:var(--slate-900);color:var(--white);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.v-vidbtn:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.v-pills{display:flex;gap:8px;flex-wrap:wrap;list-style:none;margin:0;padding:0}
.v-pill{min-height:30px;display:inline-flex;align-items:center;padding:3px 12px;border-radius:var(--radius-pill);font-size:13px;font-weight:700;background:var(--slate-800);color:var(--white)}
.v-pill-fit{background:var(--good-bg);color:var(--good)}
.v-slide:focus-visible{outline:3px solid var(--amber-400);outline-offset:-3px}
.v-play-big{inset:auto auto 14px 12px;font-size:13px;padding:4px 10px}
.v-dots{position:absolute;left:0;right:0;bottom:14px;display:flex;justify-content:center;gap:6px;pointer-events:none}
.v-dots i{width:7px;height:7px;border-radius:50%;background:var(--white);opacity:.45}
.v-dots i.on{opacity:1}
.v-herobar{position:absolute;left:0;right:0;bottom:0;height:5px;background:var(--slate-700)}
.v-herobar i{display:block;height:100%;background:var(--amber)}
.v-full .v-hero{height:30dvh}
.v-ind{display:flex;flex-direction:column;gap:6px;margin-top:-4px}
.v-rate{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:17px}
.v-good{font-size:12px;font-weight:700;padding:3px 10px;border-radius:var(--radius-pill);background:var(--good-bg);color:var(--good)}
.v-fit{font-size:14px;color:var(--slate-300)}
.v-fit b{color:var(--white)}
.v-sum-ai{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:var(--radius-inset);background:var(--slate-800)}
.v-sumtitle{margin:0;font-size:17px;font-weight:800;color:var(--white);line-height:1.25}
.v-sum-ai p{margin:0;font-size:14px;line-height:1.45;color:var(--slate-200)}
.v-card > *{flex:none}
.v-mark{position:absolute;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;pointer-events:none}
.v-mark i{display:block;border:3px solid var(--amber-400);border-radius:50%}
.v-mark b{margin-top:4px;padding:2px 8px;border-radius:var(--radius-pill);background:var(--slate-900);color:var(--amber-400);font-size:12px;white-space:nowrap}
.v-marks{position:absolute;left:10px;bottom:8px;z-index:3;width:44px;height:44px;display:flex;align-items:center;justify-content:center;padding:0;border-radius:50%;border:0;background:rgba(15,23,42,.85);color:var(--white);cursor:pointer}
.v-marks[aria-pressed="true"]{color:var(--amber-400)}
.v-marks svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.v-marks:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.v-dayhead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:-6px}
.v-fill{white-space:nowrap;font-size:28px;font-weight:800;line-height:1.1;color:var(--white)}
.v-payside{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
.v-paybig{font-size:30px;font-weight:800;line-height:1;color:var(--amber-400)}
.v-paynote{font-size:12px;color:var(--slate-400)}
.v-priceunit{display:flex;flex-direction:column;gap:2px}
.v-split{border:0;border-top:1px solid var(--slate-700);width:100%;margin:2px 0}
.v-head-a .v-title{font-size:18px;color:var(--slate-200)}
.v-head-b .v-priceunit{background:var(--slate-800);border-radius:var(--radius-inset);padding:12px 14px}
.v-head-b .v-title{font-size:18px}
.v-jobeyebrow{font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--slate-300);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:-6px}
.v-priceline{display:flex;align-items:baseline;gap:8px}
.v-about{font-size:22px;font-weight:700;color:var(--amber-400)}
.v-pricebig{font-size:56px;font-weight:800;line-height:1;color:var(--amber-400);letter-spacing:-1px}
.v-unitbig{font-size:24px;font-weight:800;color:var(--white)}
.v-exact{font-size:13px;color:var(--slate-400)}
.v-payline{font-size:12px;color:var(--slate-400)}
.v-payline b{font-size:24px;font-weight:800;color:var(--amber-400)}
.v-payside .v-range{width:120px}
.v-where{font-size:14px;font-weight:600;color:var(--slate-300);margin-top:-8px}
.v-picks{display:flex;flex-direction:column;gap:6px}
.v-badges{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:5px}
.v-badges li{display:inline-flex;align-items:center;gap:4px;min-height:30px;padding:3px 8px 3px 6px;border-radius:var(--radius-pill);font-size:12.5px;font-weight:700;white-space:nowrap}
.v-badges svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.v-badges li.met{background:rgba(220,252,231,.12);color:var(--good-bg);border:1px solid rgba(220,252,231,.35)}
.v-badges li.miss{color:var(--amber-400);border:2px solid var(--amber-400)}
.v-badges li.extra{color:var(--slate-200);border:1px solid var(--slate-600)}
.v-setup .v-card{gap:12px}
.v-setuptitle{margin:8px 0 0;font-size:24px;font-weight:800;color:var(--white)}
.v-setupsub{margin:0;font-size:14px;line-height:1.45;color:var(--slate-300)}
.v-pickgrid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:8px}
.v-pickgrid button{width:100%;min-height:96px;display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:12px;border-radius:var(--radius-inset);border:2px solid var(--slate-700);background:var(--slate-800);color:var(--white);font:inherit;text-align:left;cursor:pointer}
.v-pickgrid button[aria-pressed="true"]{border-color:var(--amber-400);background:rgba(251,191,36,.1)}
.v-pickgrid button:disabled{opacity:.45;cursor:not-allowed}
.v-pickgrid button:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.v-pickgrid svg{width:24px;height:24px;fill:none;stroke:var(--amber-400);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.v-pickgrid b{font-size:15px}
.v-pickgrid span{font-size:12px;color:var(--slate-300);line-height:1.35}
.v-setupcount{display:block;text-align:center;font-size:13px;color:var(--slate-300);margin-bottom:6px}
.v-fitline{display:flex;align-items:center;gap:6px;font-size:14px;font-weight:700;color:var(--amber-400)}
.v-fitline.all{color:var(--good-bg)}
.v-fitmark{width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;background:var(--amber-400);color:var(--slate-900)}
.v-fitline.all .v-fitmark{background:var(--good-bg);color:var(--good)}
.v-vitals li.met{border-color:var(--slate-600)}
.v-vitals li.miss{border:2px solid var(--amber-400);color:var(--amber-400)}
.v-vitals li.miss svg{stroke:var(--amber-400)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.v-vitals{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:5px}
.v-vitals li{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:2px 8px 2px 6px;border-radius:var(--radius-pill);border:1px solid var(--slate-700);font-size:12px;font-weight:600;color:var(--slate-200);white-space:nowrap}
.v-vitals svg{width:16px;height:16px;fill:none;stroke:var(--slate-300);stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.v-lines{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.v-lines li{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--slate-700)}
.v-lines li:first-child{border-top:0;padding-top:2px}
.v-lines span{display:flex;flex-direction:column;gap:2px;min-width:0}
.v-lines b{font-size:14px;font-weight:600;color:var(--white);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v-lines small{font-size:12px;color:var(--slate-400);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v-lines em{font-style:normal;font-size:13px;font-weight:600;color:var(--slate-300);white-space:nowrap}
.v-site{font-size:12px;color:var(--slate-400)}
.v-ai{align-self:flex-start;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--amber-400)}
.v-done{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;background:var(--amber);color:var(--slate-900);clip-path:circle(150% at 50% 92%);animation:v-fill .45s cubic-bezier(.2,.7,.2,1) both}
.v-tick{width:96px;height:96px;fill:none;stroke:var(--slate-900);stroke-width:5;stroke-linecap:round;stroke-linejoin:round}
.v-tick circle{stroke-dasharray:183;stroke-dashoffset:183;animation:v-draw .5s .35s ease-out forwards}
.v-tick path{stroke-dasharray:40;stroke-dashoffset:40;animation:v-draw .3s .75s ease-out forwards}
.v-done-h{font-size:34px;font-weight:800;opacity:0;animation:v-up .35s .9s ease-out forwards}
.v-done-s{font-size:16px;font-weight:600;opacity:0;animation:v-up .35s 1.05s ease-out forwards}
.v-done-n{font-size:13px;font-weight:600;opacity:0;animation:v-up .35s 1.2s ease-out forwards}
.v-done .v-link{color:var(--slate-900)}
.v-done .v-link:focus-visible{outline-color:var(--navy)}
@keyframes v-fill{from{clip-path:circle(0% at 50% 92%)}to{clip-path:circle(150% at 50% 92%)}}
@keyframes v-draw{to{stroke-dashoffset:0}}
@keyframes v-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.v-done,.v-tick circle,.v-tick path,.v-done-h,.v-done-s,.v-done-n{animation:none;opacity:1;stroke-dashoffset:0;clip-path:none}}
.v-job{flex:1;padding:18px;display:flex;flex-direction:column;gap:10px}
`;

const Pin = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      fill="currentColor"
      d="M8 1a5 5 0 0 0-5 5c0 3.8 5 9 5 9s5-5.2 5-9a5 5 0 0 0-5-5Zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"
    />
  </svg>
);
const Cal = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path fill="none" stroke="currentColor" strokeWidth="2" d="M3 4h10v9H3zM3 7h10M6 2v3m4-3v3" />
  </svg>
);

function Chips({ icons, when }: { icons: boolean; when: boolean }) {
  return (
    <ul className="v-chips" aria-label="About the job" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      <li className="v-chip">{icons && <Pin />}12 min · NG5</li>
      {when && <li className="v-chip">{icons && <Cal />}This week</li>}
    </ul>
  );
}

function Strip({ show, onOpen }: { show: boolean; onOpen: (i: number) => void }) {
  if (!show) return null;
  return (
    <div className="v-strip" role="list" aria-label="Customer photos and video">
      {MEDIA.map((m, i) => (
        <button
          key={m.src}
          role="listitem"
          className="v-th"
          onClick={() => onOpen(i)}
          aria-label={`Open ${m.alt}`}
        >
          <img src={m.src} alt="" />
          {m.video && <span className="v-play">▶ {m.video}</span>}
        </button>
      ))}
    </div>
  );
}

function Details() {
  return (
    <details className="v-det">
      <summary className="v-sum">Details</summary>
      <ul>
        <li>Kitchen mixer tap drips at the base</li>
        <li>Fist-sized hole in hallway plasterboard</li>
        <li>Customer has the replacement cartridge</li>
      </ul>
    </details>
  );
}

function Foot({ onAccept }: { onAccept?: () => void }) {
  return (
    <div className="v-foot">
      <Button variant="amber" size="lg" onClick={onAccept}>
        Accept job
      </Button>
      <button className="v-link">Decline</button>
    </div>
  );
}

type S = {
  days?: number;
  head?: string;
  ind?: string;
  full?: boolean;
  paused: boolean;
  media: boolean;
  when: boolean;
  icons: boolean;
  open: (i: number) => void;
};
const SECONDS = 24 * 60 + 18;

/** A: Uber classic. Dark card, pay and ring side by side at the top. */
function A(s: S) {
  return (
    <div className="v-phone v-dark">
      <div className="v-card">
        <div className="v-row">
          <div>
            <div className="v-pay">£96</div>
            <span className="v-mat">+ materials</span>
          </div>
          <div>
            <OfferClock seconds={SECONDS} paused={s.paused} className="v-ringonly" />
            <div className="v-ringcap">{s.paused ? 'Paused until 8am' : 'to decide'}</div>
          </div>
        </div>
        <h3 className="v-title" title={JOB}>
          {JOB}
        </h3>
        <Chips icons={s.icons} when={s.when} />
        <Strip show={s.media} onOpen={s.open} />
        <Details />
      </div>
      <Foot />
    </div>
  );
}

/** B: Light and centred. A thin clock bar across the top, pay centred. */
function B(s: S) {
  return (
    <div className="v-phone v-light">
      <div className="v-card" style={{ alignItems: 'stretch' }}>
        <div>
          <div className="v-bar" role="img" aria-label={s.paused ? 'Paused until 8am' : '24 minutes left'}>
            <i style={{ width: s.paused ? '100%' : `${(SECONDS / 1800) * 100}%` }} />
          </div>
          <div className="v-row" style={{ marginTop: 6 }}>
            <span className="hs-tiny">{s.paused ? 'Paused until 8am' : '24 min to decide'}</span>
            <span className="hs-tiny hs-mut">New offer</span>
          </div>
        </div>
        <div style={{ textAlign: 'center', marginTop: 12 }}>
          <div className="v-pay" style={{ fontSize: 72 }}>
            £96
          </div>
          <span className="v-mat" style={{ display: 'inline-block', marginTop: 6 }}>
            + materials
          </span>
        </div>
        <h3 className="v-title" style={{ textAlign: 'center' }} title={JOB}>
          {JOB}
        </h3>
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Chips icons={s.icons} when={s.when} />
        </div>
        <Strip show={s.media} onOpen={s.open} />
        <Details />
      </div>
      <Foot />
    </div>
  );
}

/** The AI summary as the job's lines: one row each, a short note and its time; then the site. */
/**
 * One plain scale for the size of a job, used on every screen: the words a tradesman says on the
 * phone. Hours for small jobs, halves of the day for middling ones, days for big ones.
 */
const half = (n: number) => String(n).replace(/\.5$/, '½').replace(/^0½$/, '½');
/** The same scale, worded to follow "for": "for 2½ hours' work", "for half a day's work". */
export function workWords(minutes: number): string {
  if (minutes < 60) return "under an hour's work";
  if (minutes <= 180) {
    const h = Math.round(minutes / 30) / 2;
    return h === 1 ? "an hour's work" : `${half(h)} hours' work`;
  }
  if (minutes <= 300) return "half a day's work";
  if (minutes <= 540) return "a full day's work";
  return `${half(Math.round(minutes / 240) / 2)} days' work`;
}
export function sizeWords(minutes: number): string {
  if (minutes < 60) return 'Under an hour';
  if (minutes <= 180) {
    const h = Math.round(minutes / 30) / 2;
    return h === 1 ? 'About an hour' : `About ${half(h)} hours`;
  }
  if (minutes <= 300) return 'Half a day';
  if (minutes <= 540) return 'A full day';
  const d = Math.round(minutes / 240) / 2;
  return `${half(d)} days`;
}
export const exact = (m: number) =>
  m % 60 ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)}h ` : ''}${m % 60}m` : `${m / 60}h`;

const LINES = [
  {
    title: 'Fix the dripping kitchen tap',
    note: 'Drips at the base; customer has the cartridge',
    time: sizeWords(60),
  },
  {
    title: 'Patch hallway wall hole',
    note: 'Fist-sized hole in plasterboard, ready for paint',
    time: sizeWords(90),
  },
];
function Summary({ lines = LINES, title }: { lines?: { title: string; time: string }[]; title?: string }) {
  const shown = lines.slice(0, 2);
  const more = lines.length - shown.length;
  return (
    <section className="v-sum-ai" aria-label="AI summary of the job">
      {title && <h3 className="v-sumtitle">{title}</h3>}
      <span className="v-ai">
        AI summary · {lines.length} {lines.length === 1 ? 'job' : 'jobs'}
        {more > 0 ? ` · +${more} more` : ''}
      </span>
      <ul className="v-lines">
        {shown.map((l) => (
          <li key={l.title}>
            <span>
              <b>{l.title}</b>
            </span>
            <em>{l.time}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A two-day job, invented, to show how the offer reads past one day. */
const BIG = {
  title: 'Fit a new kitchen worktop',
  lines: [
    { title: 'Remove the old worktop', time: sizeWords(240) },
    { title: 'Cut, fit and join the new worktop', time: sizeWords(480) },
    { title: 'Seal, fit the sink back, tidy up', time: sizeWords(240) },
  ],
};
/** His week as it stands, in mornings and afternoons: booked or free. Nothing of this job is placed. */
const WEEK: { day: string; am: boolean; pm: boolean }[] = [
  { day: 'Mon', am: true, pm: true },
  { day: 'Tue', am: true, pm: false },
  { day: 'Wed', am: true, pm: true },
  { day: 'Thu', am: false, pm: false },
  { day: 'Fri', am: false, pm: false },
];
/** Free time in his words: a whole free day by name, a free half as "Tue afternoon". */
const freeWords = WEEK.flatMap((d) =>
  !d.am && !d.pm ? [d.day] : !d.am ? [`${d.day} morning`] : !d.pm ? [`${d.day} afternoon`] : [],
);

/** His week as five small day bars: what is booked, what this job fills, what is free. */
export function WeekStrip() {
  const free = freeWords.length ? freeWords.join(', ') : 'none this week';
  return (
    <div className="v-week">
      <style>{DAYBAR_CSS}</style>
      <div
        className="v-wdays"
        role="img"
        aria-label={`Your week in mornings and afternoons. Free: ${free}. The customer picks from your free time.`}
      >
        {WEEK.map((d) => (
          <div key={d.day} className="v-wday">
            <span className="v-halves">
              <i className={d.am ? 'booked' : 'free'} />
              <i className={d.pm ? 'booked' : 'free'} />
            </span>
            <b>{d.day}</b>
          </div>
        ))}
      </div>
      <div className="v-dkey">
        <span aria-hidden="true">
          <i className="booked" /> Booked
        </span>
        <span aria-hidden="true">
          <i className="free" /> Free
        </span>
        <b className="v-dcap" aria-hidden="true">
          Free: {free}
        </b>
      </div>
    </div>
  );
}

/** The things that make a job easy or awkward, as small outline icons with a word or two. */
const VITAL_ICONS: Record<string, ReactNode> = {
  parking: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M10 16V8h3a2.5 2.5 0 0 1 0 5h-3" />
    </>
  ),
  ground: <path d="M4 11l8-6 8 6M6 10v9h12v-9M10 19v-5h4v5" />,
  kit: (
    <>
      <rect x="3" y="8" width="18" height="11" rx="2" />
      <path d="M9 8V5h6v3M3 13h18" />
    </>
  ),
  clear: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M8 12l3 3 5-6" />
    </>
  ),
  two: (
    <>
      <circle cx="8" cy="8" r="3" />
      <circle cx="16" cy="8" r="3" />
      <path d="M3 19c0-3 2.2-5 5-5s5 2 5 5M11 19c0-3 2.2-5 5-5s5 2 5 5" />
    </>
  ),
  big: <path d="M3 8l9-4 9 4v9l-9 4-9-4zM3 8l9 4 9-4M12 12v9" />,
  close: <path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />,
  short: (
    <>
      <circle cx="12" cy="13" r="7" />
      <path d="M12 10v3l2 2M10 3h4" />
    </>
  ),
  ladder: <path d="M8 3v18M16 3v18M8 7h8M8 11h8M8 15h8M8 19h8" />,
  returning: <path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" />,
  route: (
    <>
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" />
    </>
  ),
  bag: <path d="M5 8h14l-1.5 12h-11zM9 8V6a3 3 0 0 1 6 0v2" />,
  indoor: <path d="M3 11l9-7 9 7M5 10v10h14V10M9 20v-6h6v6" />,
  week: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4M7 14h2M11 14h2M15 14h2" />
    </>
  ),
  trade: <path d="M14 6a4 4 0 0 0 5 5l-9 9a2 2 0 0 1-3-3l9-9a4 4 0 0 1-2-2zM5 5l3 3" />,
  solo: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5" />
    </>
  ),
};

/**
 * The set he picks from at sign-up: up to four that matter most to him. Each is something a job can
 * be checked against before it is offered, and matching uses the same picks. Invented wording for
 * the mock; the real set is a founder decision.
 */
export const PICK_SET: { key: string; icon: string; badge: string; long: string }[] = [
  { key: 'close', icon: 'close', badge: 'Close', long: 'Close to home (under 20 min drive)' },
  { key: 'short', icon: 'short', badge: 'Short', long: 'Short jobs (half a day or less)' },
  { key: 'parking', icon: 'parking', badge: 'Parking', long: 'Easy parking at the door' },
  { key: 'kit', icon: 'kit', badge: 'Usual kit', long: 'Only the kit I already carry' },
  { key: 'route', icon: 'route', badge: 'Joins up', long: 'Near my other jobs that day' },
  { key: 'ground', icon: 'ladder', badge: 'No ladders', long: 'Ground level, no tall ladders' },
  { key: 'solo', icon: 'solo', badge: 'Solo', long: 'One-person jobs' },
  { key: 'bag', icon: 'bag', badge: 'No shopping', long: 'Materials already there' },
  { key: 'indoor', icon: 'indoor', badge: 'Indoors', long: 'Indoor work' },
  { key: 'week', icon: 'week', badge: 'Weekdays', long: 'Weekdays only' },
  { key: 'trade', icon: 'trade', badge: 'My trades', long: 'The work I am best at' },
  { key: 'returning', icon: 'returning', badge: 'Regulars', long: 'Customers I have worked for' },
];
const pickOf = (key: string) => PICK_SET.find((p) => p.key === key)!;
/** What he picked at sign-up as mattering most (up to four). Invented for the mock. */
const HIS_PICKS = ['close', 'short', 'parking', 'kit'].map(pickOf);
/** How a job meets each pick: met, or missed with the plain reason. */
const JOB_FIT: Record<'small' | 'big', Record<string, true | string>> = {
  small: { close: true, short: true, parking: true, kit: true },
  big: { close: true, short: '2 days', parking: true, kit: 'Big materials' },
};
const EXTRAS: Record<'small' | 'big', { icon: string; words: string }[]> = {
  small: [],
  big: [{ icon: 'two', words: '2 people' }],
};
function Picks({ which }: { which: 'small' | 'big' }) {
  const fit = JOB_FIT[which];
  const met = HIS_PICKS.filter((p) => fit[p.key] === true).length;
  return (
    <ul className="v-badges" aria-label={`Fits ${met} of your ${HIS_PICKS.length} picks`}>
      {HIS_PICKS.map((p) => {
        const r = fit[p.key];
        return (
          <li key={p.key} className={r === true ? 'met' : 'miss'}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {VITAL_ICONS[p.icon]}
            </svg>
            {r === true ? p.badge : r}
            <span className="sr">{r === true ? `: ${p.long}, yes` : `: not ${p.long.toLowerCase()}`}</span>
          </li>
        );
      })}
      {EXTRAS[which].map((v) => (
        <li key={v.words} className="extra">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {VITAL_ICONS[v.icon]}
          </svg>
          {v.words}
        </li>
      ))}
    </ul>
  );
}

/** Sign-up: he picks up to four that matter most. Prototype: /__variants?s=picks. */
export function PicksSetup() {
  const [picked, setPicked] = useState<string[]>(['close', 'short']);
  const full = picked.length >= 4;
  return (
    <div className="v-phone v-dark v-full v-setup">
      <style>{css}</style>
      <div className="v-card">
        <h1 className="v-setuptitle">What matters most to you?</h1>
        <p className="v-setupsub">
          Pick up to four. Every job we offer shows how it fits them, and we send you more of the jobs that
          do.
        </p>
        <ul className="v-pickgrid" role="group" aria-label="Your picks, up to four">
          {PICK_SET.map((p) => {
            const on = picked.includes(p.key);
            return (
              <li key={p.key}>
                <button
                  aria-pressed={on}
                  disabled={!on && full}
                  onClick={() => setPicked(on ? picked.filter((k) => k !== p.key) : [...picked, p.key])}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    {VITAL_ICONS[p.icon]}
                  </svg>
                  <b>{p.badge}</b>
                  <span>{p.long}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="v-foot">
        <span className="v-setupcount" role="status">
          {picked.length} of 4 picked
        </span>
        <Button variant="amber" size="lg" disabled={picked.length === 0}>
          Continue
        </Button>
      </div>
    </div>
  );
}

const DAYBAR_CSS = `
.v-week{display:flex;flex-direction:column;gap:6px}
.v-wdays{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
.v-wday{display:flex;flex-direction:column;align-items:center;gap:4px;font-size:11px;color:var(--slate-400)}
.v-wday.job b{color:var(--amber-400)}
.v-halves{display:grid;grid-template-columns:1fr 1fr;gap:2px;width:100%;height:20px}
.v-halves i{display:block;border-radius:4px}
.v-halves i.booked{background:var(--slate-500)}
.v-halves i.free{border:1px dashed var(--slate-600)}
.v-wbar{display:flex;flex-direction:column-reverse;gap:2px;width:100%;height:22px}
.v-wbar i{display:block;border-radius:4px;min-height:4px}
.v-wbar i.booked{background:var(--slate-500)}
.v-wbar i.this{background:var(--amber-400)}
.v-wbar i.free{background:none;border:1px dashed var(--slate-600)}
.v-daybar{display:flex;flex-direction:column;gap:6px}
.v-dbar{display:flex;gap:3px;height:14px}
.v-dbar i{display:block;border-radius:4px;min-width:6px}
.v-dbar i.booked,.v-dkey i.booked{background:var(--slate-500)}
.v-dbar i.this,.v-dkey i.this{background:var(--amber-400)}
.v-dbar i.free,.v-dkey i.free{background:none;border:1px dashed var(--slate-600)}
.v-dkey{display:flex;align-items:center;gap:10px;font-size:11px;color:var(--slate-400)}
.v-dkey .v-dcap{margin-left:auto}
.v-dkey i{display:inline-block;width:10px;height:10px;border-radius:3px;vertical-align:-1px;margin-right:3px}
.v-dcap{font-size:13px;color:var(--slate-200);font-weight:600}
.v-daybar.light .v-dcap{color:var(--white)}
`;

/** His day as a bar: what is booked, this job, and what is left; money follows the day. */
export function DayBar({
  segments,
  caption,
  light,
}: {
  segments: { label: string; minutes: number; kind: 'booked' | 'this' | 'free' }[];
  caption: string;
  light?: boolean;
}) {
  const total = segments.reduce((t, x) => t + x.minutes, 0);
  return (
    <div className={`v-daybar${light ? ' light' : ''}`}>
      <style>{DAYBAR_CSS}</style>
      <div
        className="v-dbar"
        role="img"
        aria-label={`${segments.map((x) => x.label).join(', ')}. Your day would reach ${caption} aim`}
      >
        {segments.map((x) => (
          <i key={x.label} className={x.kind} style={{ flexGrow: x.minutes / total }} />
        ))}
      </div>
      <div className="v-dkey">
        <span aria-hidden="true">
          <i className="booked" /> Booked
        </span>
        <span aria-hidden="true">
          <i className="this" /> This job
        </span>
        <span aria-hidden="true">
          <i className="free" /> Free
        </span>
        <b className="v-dcap" aria-hidden="true">
          {caption}
        </b>
      </div>
    </div>
  );
}

/** A customer video: plays muted on a loop while mostly in view, unless he prefers less motion. */
export function AutoVideo({ clip, poster, label }: { clip: string; poster: string; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) setPaused(true);
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !still && !video.dataset.held) void video.play().catch(() => undefined);
        else video.pause();
      },
      { threshold: 0.6 },
    );
    seen.observe(video);
    return () => seen.disconnect();
  }, []);
  const toggle = () => {
    const video = ref.current;
    if (!video) return;
    if (video.paused) {
      delete video.dataset.held;
      void video.play();
      setPaused(false);
    } else {
      video.dataset.held = '1';
      video.pause();
      setPaused(true);
    }
  };
  return (
    <>
      <video
        ref={ref}
        src={clip}
        poster={poster}
        muted
        loop
        playsInline
        preload="metadata"
        aria-label={label}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button
        className="v-vidbtn"
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
        aria-label={playing ? 'Pause video' : 'Play video'}
      >
        {playing ? 'Pause' : paused ? 'Play' : 'Play'}
      </button>
    </>
  );
}

/** C: Media-led. A swipeable hero of the customer's photos and video; pay right under it. */
/** Where the accepted offer goes next: the price and scope check. */
const QUOTE_URL = '/__variants?s=quote&v=b';

/** The moment it is his: amber fills from the button, a tick draws, the job and day settle in. */
function Accepted({ onReplay }: { onReplay: () => void }) {
  useEffect(() => {
    const t = setTimeout(() => location.assign(QUOTE_URL), 2600);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="v-done" role="status" aria-live="polite">
      <svg className="v-tick" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="29" />
        <path d="M19 33l9 9 17-19" />
      </svg>
      <b className="v-done-h">It's yours</b>
      <span className="v-done-s">Fix tap, patch wall hole</span>
      <span className="v-done-n">Next: check the quote</span>
      <Button variant="dark" block={false} autoFocus onClick={() => location.assign(QUOTE_URL)}>
        Check the quote
      </Button>
      <button className="v-link" onClick={onReplay}>
        Replay
      </button>
    </div>
  );
}

function C(s: S) {
  const [left, setLeft] = useState(SECONDS);
  useEffect(() => {
    if (s.paused) return;
    const id = window.setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearInterval(id);
  }, [s.paused]);
  const [marksOn, setMarksOn] = useState(true);
  const [at, setAt] = useState(0);
  const [done, setDone] = useState(false);
  return (
    <div className={`v-phone v-dark${s.full ? ' v-full' : ''}`}>
      {done && <Accepted onReplay={() => setDone(false)} />}
      {s.media && (
        <div className="v-hero">
          <div
            className="v-swipe"
            role="list"
            aria-label="Customer photos and video"
            onScroll={(e) => {
              const el = e.currentTarget;
              setAt(Math.round(el.scrollLeft / el.clientWidth));
            }}
          >
            {MEDIA.map((m, i) => (
              <div key={m.src} role="listitem" className="v-slide">
                <img className="v-blur" src={m.src} alt="" aria-hidden="true" />
                {m.clip ? (
                  <AutoVideo clip={m.clip} poster={m.src} label={m.alt} />
                ) : (
                  <img src={m.src} alt="" />
                )}
                <button
                  className="v-open"
                  onClick={() => s.open(i)}
                  aria-label={`Open ${m.alt} full screen`}
                />
                {m.video && <span className="v-play v-play-big">▶ {m.video}</span>}
                {marksOn &&
                  (MARKS[i] ?? []).map((k) => (
                    <span
                      key={k.label}
                      className="v-mark"
                      style={{ left: `${k.x}%`, top: `${k.y}%` }}
                      aria-hidden="true"
                    >
                      <i
                        style={{
                          width: `${k.r * 2}vw`,
                          height: `${k.r * 2}vw`,
                          maxWidth: k.r * 8,
                          maxHeight: k.r * 8,
                        }}
                      />
                      <b>{k.label}</b>
                    </span>
                  ))}
              </div>
            ))}
          </div>
          {s.paused && <span className="v-ring">Paused until 8am</span>}
          {(MARKS[at] ?? []).length > 0 && (
            <button
              className="v-marks"
              aria-pressed={marksOn}
              aria-label={marksOn ? 'Hide the marks on the photo' : 'Show the marks on the photo'}
              onClick={() => setMarksOn(!marksOn)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="7" strokeDasharray={marksOn ? undefined : '3 3'} />
                <circle cx="12" cy="12" r="2" />
                {!marksOn && <path d="M4 4l16 16" />}
              </svg>
            </button>
          )}
          <span className="v-count" aria-hidden="true">
            {at + 1} / {MEDIA.length}
          </span>
          <div className="v-dots" aria-hidden="true">
            {MEDIA.map((m, i) => (
              <i key={m.src} className={i === at ? 'on' : ''} />
            ))}
          </div>
        </div>
      )}
      <div className={`v-card v-head-${s.head ?? 'c'}`}>
        <div className="v-pricerow">
          <div
            className="v-priceunit"
            aria-label={`About ${(s.days ?? 1) > 1 ? '£400' : '£63'} for ${workWords((s.days ?? 1) > 1 ? 960 : 150)}.`}
          >
            <span className="v-priceline" aria-hidden="true">
              <span className="v-about">About</span>
              <b className="v-pricebig">{(s.days ?? 1) > 1 ? '£400' : '£63'}</b>
            </span>
            <span className="v-unitbig">for {workWords((s.days ?? 1) > 1 ? 960 : 150)}</span>
          </div>
          {s.media && !s.paused && (
            <div className="v-clockbox">
              <OfferClock seconds={left} className="v-ringonly v-clocksm" />
              <span className="v-ringcap">to decide</span>
            </div>
          )}
        </div>
        {!s.media && (
          <div>
            <OfferClock seconds={SECONDS} paused={s.paused} className="v-ringonly" />
            <div className="v-ringcap">{s.paused ? 'Paused until 8am' : 'to decide'}</div>
          </div>
        )}
        {s.head === 'a' && <hr className="v-split" aria-hidden="true" />}
        {s.head !== 'c' && (
          <h3 className="v-title" title={(s.days ?? 1) > 1 ? BIG.title : JOB}>
            {(s.days ?? 1) > 1 ? BIG.title : JOB}
          </h3>
        )}
        <span className="v-where">12 min drive · NG5 · wanted this week</span>
        <Picks which={(s.days ?? 1) > 1 ? 'big' : 'small'} />
        <Summary
          lines={(s.days ?? 1) > 1 ? BIG.lines : LINES}
          title={s.head === 'c' ? ((s.days ?? 1) > 1 ? BIG.title : JOB) : undefined}
        />
      </div>
      <Foot onAccept={() => setDone(true)} />
    </div>
  );
}

/** Heads-up: he is on a job; the next offer waits as a bottom sheet. */
function HeadsUp({ icons }: { icons: boolean }) {
  return (
    <div className="v-phone v-light">
      <div className="v-job">
        <span className="hs-ey">On site now</span>
        <h3 className="v-title">Re-grout bathroom tiles</h3>
        <p className="hs-tiny hs-mut">Arrived 10:02 · about 1h left</p>
      </div>
      <div className="v-sheet" role="region" aria-label="Next job offer">
        <div className="v-row">
          <span className="hs-ey" style={{ color: 'var(--amber-400)' }}>
            Next job · 24 min to decide
          </span>
        </div>
        <div className="v-row">
          <b style={{ fontSize: 17 }}>Fix tap, patch wall hole</b>
          <b style={{ fontSize: 28, color: 'var(--amber-400)' }}>£96</b>
        </div>
        <span className="hs-tiny">{icons ? '⟶ ' : ''}12 min after this job · ~½ day · This week</span>
        <div className="v-row">
          <button className="v-link" style={{ color: 'var(--white)' }}>
            See it
          </button>
          <Button variant="amber" style={{ flex: 1 }}>
            Accept next
          </Button>
        </div>
      </div>
    </div>
  );
}

function Toggle({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <Button
      size="sm"
      variant={on ? 'amber' : 'ghost'}
      block={false}
      aria-pressed={on}
      onClick={() => set(!on)}
    >
      {label}: {on ? 'on' : 'off'}
    </Button>
  );
}

export function OfferVariants() {
  const [paused, setPaused] = useState(false);
  const [media, setMedia] = useState(true);
  const [when, setWhen] = useState(true);
  const [icons, setIcons] = useState(true);
  const [viewing, setViewing] = useState<number | null>(null);
  const s: S = { paused, media, when, icons, open: setViewing };
  const shown = viewing === null ? null : MEDIA[viewing]!;
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const fit = () => setScale(Math.min(1, (window.innerWidth - 32) / 1560));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  const params = new URLSearchParams(location.search);
  if (params.get('v') === 'c') {
    const flag = (name: string, on: boolean) => (params.has(name) ? params.get(name) === '1' : on);
    return (
      <>
        <style>{css}</style>
        <C
          full
          days={Number(params.get('days') ?? 1)}
          head={params.get('head') ?? 'c'}
          ind={params.get('ind') ?? 'both'}
          paused={flag('paused', false)}
          media={flag('media', true)}
          when={flag('when', true)}
          icons={flag('icons', true)}
          open={setViewing}
        />
        {shown && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={shown.alt}
            onKeyDown={(e) => e.key === 'Escape' && setViewing(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'var(--slate-900)',
              display: 'flex',
              flexDirection: 'column',
              zIndex: 10,
            }}
          >
            <Button
              variant="slate"
              block={false}
              autoFocus
              onClick={() => setViewing(null)}
              style={{ margin: 12, alignSelf: 'flex-end' }}
            >
              Close
            </Button>
            {shown.clip ? (
              <video
                src={shown.clip}
                poster={shown.src}
                controls
                autoPlay
                muted
                loop
                playsInline
                aria-label={shown.alt}
                style={{ flex: 1, minHeight: 0, objectFit: 'contain' }}
              />
            ) : (
              <img src={shown.src} alt={shown.alt} style={{ flex: 1, minHeight: 0, objectFit: 'contain' }} />
            )}
          </div>
        )}
      </>
    );
  }
  return (
    <main className="v-page">
      <style>{css}</style>
      <h1 style={{ margin: 0, fontSize: 20 }}>Offer layouts: pick one</h1>
      <div className="v-ctl">
        <Toggle label="Out of hours" on={paused} set={setPaused} />
        <Toggle label="Photos" on={media} set={setMedia} />
        <Toggle label="Timeframe" on={when} set={setWhen} />
        <Toggle label="Icons" on={icons} set={setIcons} />
      </div>
      <div className="v-grid" style={{ zoom: scale }}>
        <section className="v-col">
          <h2>A · Classic</h2>
          <p className="v-why">Pay and clock share the top line. Dark, like the driver app.</p>
          <A {...s} />
        </section>
        <section className="v-col">
          <h2>B · Centred</h2>
          <p className="v-why">Thin clock bar, pay centred and biggest. Light card.</p>
          <B {...s} />
        </section>
        <section className="v-col">
          <h2>C · Photo first</h2>
          <p className="v-why">The customer's photo leads; pay right under it.</p>
          <C {...s} />
        </section>
        <section className="v-col">
          <h2>Heads-up</h2>
          <p className="v-why">On a job: the next offer as a bottom sheet.</p>
          <HeadsUp icons={icons} />
        </section>
      </div>
      {shown && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={shown.alt}
          onKeyDown={(e) => e.key === 'Escape' && setViewing(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'var(--slate-900)',
            display: 'flex',
            flexDirection: 'column',
            zIndex: 10,
          }}
        >
          <Button
            variant="slate"
            block={false}
            autoFocus
            onClick={() => setViewing(null)}
            style={{ margin: 12, alignSelf: 'flex-end' }}
          >
            Close
          </Button>
          {shown.clip ? (
            <video
              src={shown.clip}
              poster={shown.src}
              controls
              autoPlay
              muted
              loop
              playsInline
              aria-label={shown.alt}
              style={{ flex: 1, minHeight: 0, objectFit: 'contain' }}
            />
          ) : (
            <img src={shown.src} alt={shown.alt} style={{ flex: 1, minHeight: 0, objectFit: 'contain' }} />
          )}
        </div>
      )}
    </main>
  );
}
