/**
 * Preview-only prototype of the handyman's Today page: one job at a time, one big next step at the
 * bottom (on my way, I'm here, start, job done), the arrival check of the quote's assumptions, and
 * before and after photos per line. Not wired to the API. Every person and job here is invented.
 */
import { Avatar } from '@handy-os/ui';
import { useState } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import holePhoto from './media/hole-in-wall.png';
import { css as workCss, Icon, TabBar } from './WorkVariants';

const css = `
.t-date{margin-left:auto;font-size:13px;font-weight:700;color:var(--slate-400)}
.t-steps{display:flex;gap:4px;padding:2px 18px 8px}
.t-steps i{flex:1;height:4px;border-radius:2px;background:var(--slate-700)}
.t-steps i.done{background:var(--good-bg)}
.t-steps i.now{background:var(--amber-400)}
.t-job{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:var(--radius-inset);background:var(--slate-800)}
.t-job h2{margin:0;font-size:19px;font-weight:800}
.t-where{display:flex;align-items:center;gap:8px;font-size:14px;color:var(--slate-300)}
.t-row{display:flex;align-items:center;gap:8px}
.t-icon{flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid var(--slate-600);background:var(--slate-900);color:var(--white);cursor:pointer}
.t-icon svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.t-icon:focus-visible,.t-big:focus-visible,.t-chip:focus-visible,.t-yn button:focus-visible,.t-shot:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.t-head{font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--slate-400)}
.t-status{display:flex;align-items:center;gap:8px;padding:12px;border-radius:var(--radius-inset);border:1px solid var(--slate-700);font-size:15px;font-weight:700}
.t-status svg{width:22px;height:22px;flex:none;fill:none;stroke:var(--amber-400);stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.t-chips{display:flex;flex-wrap:wrap;gap:6px}
.t-chip{min-height:44px;padding:0 14px;border-radius:999px;border:1px solid var(--slate-500);background:var(--slate-800);color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.t-check{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-800)}
.t-check p{margin:0;font-size:15px;font-weight:700}
.t-yn{display:flex;gap:8px}
.t-yn button{flex:1;min-height:44px;border-radius:12px;border:1px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.t-yn button[aria-pressed="true"].yes{background:var(--good-bg);border-color:var(--good-bg);color:var(--good)}
.t-yn button[aria-pressed="true"].no{background:var(--amber-400);border-color:var(--amber-400);color:var(--slate-900)}
.t-fallback{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:10px;border:1px dashed var(--amber-400);font-size:13px;color:var(--amber-400)}
.t-fallback b{color:var(--white);font-size:14px}
.t-line{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-800)}
.t-line > b{font-size:15px}
.t-shots{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.t-shot{position:relative;height:92px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;border-radius:12px;border:1px dashed var(--slate-500);background:var(--slate-900);color:var(--slate-300);font:inherit;font-size:13px;font-weight:700;cursor:pointer;overflow:hidden}
.t-shot svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.t-shot img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.t-shot.took{border-style:solid;border-color:var(--good-bg)}
.t-shot.took span{position:absolute;left:6px;bottom:6px;padding:2px 8px;border-radius:999px;background:var(--slate-900);color:var(--good-bg);font-size:11px}
.t-more{display:flex;gap:8px}
.t-more button{flex:1;min-height:52px;display:flex;align-items:center;justify-content:center;gap:6px;border-radius:12px;border:1px solid var(--slate-600);background:none;color:var(--white);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.t-more svg{width:18px;height:18px;fill:none;stroke:var(--amber-400);stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.t-act{padding:10px 14px 6px;border-top:1px solid var(--slate-800)}
.t-big{width:100%;min-height:64px;display:flex;align-items:center;justify-content:center;gap:10px;border:0;border-radius:999px;background:var(--amber-400);color:var(--slate-900);font:inherit;font-size:20px;font-weight:800;cursor:pointer}
.t-big svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.t-big:disabled{background:var(--slate-700);color:var(--slate-400);cursor:default}
.t-hint{display:block;text-align:center;font-size:12px;color:var(--slate-400);margin-top:6px}
.t-done{display:flex;flex-direction:column;align-items:center;gap:6px;padding:18px 12px;text-align:center}
.t-done .t-tick{width:72px;height:72px;border-radius:50%;background:var(--good-bg);color:var(--good);display:flex;align-items:center;justify-content:center}
.t-done .t-tick svg{width:40px;height:40px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.t-earn{font-size:28px;font-weight:800;color:var(--amber-400)}
.t-next{width:100%;box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:var(--radius-inset);background:var(--slate-800);text-align:left}
`;

type Stage = 'ready' | 'way' | 'here' | 'work' | 'done';
const ORDER: Stage[] = ['ready', 'way', 'here', 'work', 'done'];
const CHECKS = [
  {
    text: 'Studs behind the plasterboard where the shelves go',
    fallback: 'No stud: heavy-duty fixings',
    more: 'About ½ hour more. Alex approves it on their phone.',
  },
  {
    text: 'Shelves and brackets are there',
    fallback: 'Not there: we rebook',
    more: 'Your call-out is paid. Ben arranges the new day.',
  },
];
const LINES = [
  { key: 'fit', title: 'Put up three shelves', before: holePhoto, after: tapPhoto },
  { key: 'fill', title: 'Fill the old fixing holes', before: holePhoto, after: holePhoto },
];

export function TodayVariants() {
  const [stage, setStage] = useState<Stage>('ready');
  const [eta, setEta] = useState('20 min');
  const [checks, setChecks] = useState<Record<number, boolean>>({});
  const [shots, setShots] = useState<Record<string, boolean>>({});
  const at = ORDER.indexOf(stage);
  const allChecked = CHECKS.every((_, i) => checks[i] !== undefined);
  const allAfter = LINES.every((l) => shots[`${l.key}-after`]);
  const next: { label: string; go: () => void; off?: boolean; hint?: string } | null =
    stage === 'ready'
      ? {
          label: "I'm on my way",
          go: () => setStage('way'),
          hint: `Alex is told you'll be there in about ${eta}`,
        }
      : stage === 'way'
        ? { label: "I'm here", go: () => setStage('here') }
        : stage === 'here'
          ? {
              label: 'Start the work',
              go: () => setStage('work'),
              off: !allChecked,
              hint: allChecked ? undefined : 'Check each one first',
            }
          : stage === 'work'
            ? {
                label: 'Job done',
                go: () => setStage('done'),
                off: !allAfter,
                hint: allAfter ? undefined : 'An after photo for each line first',
              }
            : null;
  return (
    <div className="w-phone">
      <style>{workCss + css}</style>
      <header className="w-top">
        <span className="w-me" aria-hidden="true">
          <Avatar initials="SS" size={32} />
        </span>
        <h1>Today</h1>
        <span className="t-date">Fri 9 Oct</span>
      </header>
      <div className="t-steps" role="img" aria-label={`Step ${at + 1} of 5`}>
        {ORDER.map((s, i) => (
          <i key={s} className={i < at ? 'done' : i === at ? 'now' : ''} />
        ))}
      </div>
      <main className="w-body">
        {stage !== 'done' && (
          <div className="t-job">
            <h2>Shelves in the box room</h2>
            <span className="t-where">Morning · Alex · NG7 · 14 min drive</span>
            <span className="t-row" style={{ marginTop: 6 }}>
              <button className="t-icon" aria-label="Directions in your maps app">
                <Icon>
                  <path d="M3 11l18-8-8 18-2-8z" />
                </Icon>
              </button>
              <button className="t-icon" aria-label="Message Alex">
                <Icon>
                  <path d="M4 5h16v11H9l-5 4z" />
                </Icon>
              </button>
              <button className="t-icon" aria-label="Call Alex through the Handy number">
                <Icon>
                  <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
                </Icon>
              </button>
            </span>
          </div>
        )}

        {stage === 'ready' && (
          <section className="w-sec" aria-label="Before you go">
            <span className="t-head">With Alex in</span>
            <div className="t-chips" role="radiogroup" aria-label="With Alex in">
              {['10 min', '20 min', '30 min', '45 min'].map((o) => (
                <button
                  key={o}
                  className="t-chip"
                  role="radio"
                  aria-checked={eta === o}
                  style={eta === o ? { background: 'var(--white)', color: 'var(--slate-900)' } : undefined}
                  onClick={() => setEta(o)}
                >
                  {o}
                </button>
              ))}
            </div>
            <span className="t-head" style={{ marginTop: 8 }}>
              Bring
            </span>
            <div className="t-status">
              <Icon>
                <rect x="3" y="8" width="18" height="11" rx="2" />
                <path d="M9 8V5h6v3" />
              </Icon>
              Stud finder, drill, 3 × shelf brackets
            </div>
          </section>
        )}

        {stage === 'way' && (
          <section className="w-sec" aria-label="On the way">
            <div className="t-status" role="status">
              <Icon>
                <path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" />
              </Icon>
              Alex knows you're on the way
            </div>
            <div className="t-chips">
              <button className="t-chip">Running late</button>
              <button className="t-chip">Can't get in</button>
            </div>
          </section>
        )}

        {stage === 'here' && (
          <section className="w-sec" aria-label="Check before you start">
            <span className="t-head">Check before you start</span>
            {CHECKS.map((c, i) => (
              <div key={c.text} className="t-check">
                <p>{c.text}</p>
                <div className="t-yn" role="radiogroup" aria-label={c.text}>
                  <button
                    className="yes"
                    role="radio"
                    aria-checked={checks[i] === true}
                    aria-pressed={checks[i] === true}
                    onClick={() => setChecks((c) => ({ ...c, [i]: true }))}
                  >
                    ✓ Yes
                  </button>
                  <button
                    className="no"
                    role="radio"
                    aria-checked={checks[i] === false}
                    aria-pressed={checks[i] === false}
                    onClick={() => setChecks((c) => ({ ...c, [i]: false }))}
                  >
                    ✕ No
                  </button>
                </div>
                {checks[i] === false && (
                  <div className="t-fallback" role="status">
                    <b>{c.fallback}</b>
                    {c.more}
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {stage === 'work' && (
          <section className="w-sec" aria-label="The work">
            {LINES.map((l) => (
              <div key={l.key} className="t-line">
                <b>{l.title}</b>
                <div className="t-shots">
                  {(['before', 'after'] as const).map((w) => {
                    const k = `${l.key}-${w}`;
                    return (
                      <button
                        key={w}
                        className={`t-shot${shots[k] ? ' took' : ''}`}
                        aria-label={`${w === 'before' ? 'Before' : 'After'} photo: ${l.title}${shots[k] ? ', taken' : ''}`}
                        onClick={() => setShots((all) => ({ ...all, [k]: !all[k] }))}
                      >
                        {shots[k] ? (
                          <>
                            <img src={w === 'before' ? l.before : l.after} alt="" />
                            <span>{w === 'before' ? 'Before ✓' : 'After ✓'}</span>
                          </>
                        ) : (
                          <>
                            <Icon>
                              <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
                              <circle cx="12" cy="13" r="3.5" />
                            </Icon>
                            {w === 'before' ? 'Before' : 'After'}
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="t-more">
              <button>
                <Icon>
                  <path d="M12 5v14M5 12h14" />
                </Icon>
                Found more work
              </button>
              <button>
                <Icon>
                  <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />
                </Icon>
                Add a receipt
              </button>
            </div>
          </section>
        )}

        {stage === 'done' && (
          <section className="t-done" aria-label="Done">
            <span className="t-tick">
              <Icon>
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </Icon>
            </span>
            <b style={{ fontSize: 22 }}>Shelves in the box room, done</b>
            <span className="t-earn">About £50</span>
            <span style={{ color: 'var(--slate-300)', fontSize: 14 }}>
              Paid Friday · photos sent to Alex with the invoice
            </span>
            <span className="t-head" style={{ marginTop: 14, alignSelf: 'flex-start' }}>
              Next
            </span>
            <a className="w-card t-next" href="/__variants?s=work">
              <span className="w-day">
                <span>Thu</span>
                <b>15</b>
              </span>
              <span className="w-main">
                <span className="w-title">Fix tap, patch wall hole</span>
                <span className="w-meta">Morning · NG5</span>
              </span>
            </a>
          </section>
        )}
      </main>
      {next && (
        <div className="t-act">
          <button className="t-big" disabled={next.off} onClick={next.go}>
            {next.label}
          </button>
          {next.hint && <span className="t-hint">{next.hint}</span>}
        </div>
      )}
      <TabBar current="today" work={2} />
    </div>
  );
}
