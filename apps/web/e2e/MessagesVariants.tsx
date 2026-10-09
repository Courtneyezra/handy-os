/**
 * Preview-only prototype of the handyman's Messages: one row per job's conversation, the ones that
 * need his reply first, then the rest by time. Each opens that job's conversation. Not wired to the
 * API. Every person and job here is invented.
 */
import { Avatar } from '@handy-os/ui';
import type { ReactNode } from 'react';
import tapPhoto from './media/dripping-tap.jpg';
import holePhoto from './media/hole-in-wall.png';
import mouldPhoto from './media/mould-on-grout.jpg';
import { css as workCss, Icon, TabBar } from './WorkVariants';

const css = `
.m-list{display:flex;flex-direction:column;gap:6px}
.m-row{display:flex;align-items:center;gap:12px;min-height:72px;padding:8px 10px;border-radius:var(--radius-inset);color:var(--white);text-decoration:none}
.m-row:focus-visible{outline:3px solid var(--amber-400);outline-offset:2px}
.m-row.unread{background:var(--slate-800)}
.m-pic{position:relative;flex:none;width:52px;height:52px}
.m-pic img{width:52px;height:52px;border-radius:14px;object-fit:cover}
.m-pic .hs-av{width:52px!important;height:52px!important;border-radius:14px}
.m-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.m-top{display:flex;align-items:baseline;gap:8px}
.m-who{font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-when{margin-left:auto;flex:none;font-size:12px;color:var(--slate-400)}
.m-row.unread .m-when{color:var(--amber-400);font-weight:700}
.m-job{font-size:12px;color:var(--slate-400);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-last{display:flex;align-items:center;gap:5px;font-size:14px;color:var(--slate-300);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-row.unread .m-last{color:var(--white);font-weight:600}
.m-last svg{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.m-last.wait{color:var(--amber-400)}
.m-last.event{color:var(--good-bg)}
.m-dot{flex:none;width:10px;height:10px;border-radius:50%;background:var(--amber-400)}
`;

interface Row {
  id: string;
  who: string;
  job: string;
  pic: string | null;
  when: string;
  last: string;
  kind?: 'wait' | 'event';
  icon?: ReactNode;
  unread?: boolean;
  href: string;
}
const CLOCK = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>
);
const TICK = <path d="M5 12.5l4.5 4.5L19 7.5" />;

/** Invented conversations for the mock. Handy's own team sits with the customers, marked as Handy. */
const NEEDS_REPLY: Row[] = [
  {
    id: 'alex',
    who: 'Alex',
    job: 'Fix tap, patch wall hole · NG5',
    pic: tapPhoto,
    when: '10:42',
    last: 'Is it OK if you come a bit later, after 11?',
    unread: true,
    href: '/__variants?s=quote&v=b&lean=1&stage=booked&thread=1',
  },
];
const OTHERS: Row[] = [
  {
    id: 'jordan',
    who: 'Jordan',
    job: 'Hang a curtain pole, fix a door · NG3',
    pic: holePhoto,
    when: '09:15',
    last: 'Waiting · goes when Jordan replies',
    kind: 'wait',
    icon: CLOCK,
    href: '/__variants?s=quote&v=b&lean=1&window=shut&thread=1',
  },
  {
    id: 'handy',
    who: 'Ben at Handy',
    job: 'Your team',
    pic: null,
    when: 'Yesterday',
    last: "Thanks Sam, Friday's payment has gone through.",
    href: '/__variants?s=messages',
  },
  {
    id: 'riley',
    who: 'Riley',
    job: 'Regrout the bathroom · NG7',
    pic: mouldPhoto,
    when: 'Mon',
    last: 'Quote accepted · deposit paid',
    kind: 'event',
    icon: TICK,
    href: '/__variants?s=quote&v=b&lean=1&stage=booked&thread=1',
  },
];

function RowLink({ r }: { r: Row }) {
  return (
    <a className={`m-row${r.unread ? ' unread' : ''}`} href={r.href}>
      <span className="m-pic">
        {r.pic ? (
          <img src={r.pic} alt="" />
        ) : (
          <Avatar initials="H" size={52} bg="var(--amber-400)" color="var(--slate-900)" />
        )}
      </span>
      <span className="m-main">
        <span className="m-top">
          <span className="m-who">{r.who}</span>
          <span className="m-when">{r.when}</span>
        </span>
        <span className="m-job">{r.job}</span>
        <span className={`m-last${r.kind ? ` ${r.kind}` : ''}`}>
          {r.icon && <Icon>{r.icon}</Icon>}
          {r.last}
        </span>
      </span>
      {r.unread && <span className="m-dot" aria-label="Unread" />}
    </a>
  );
}

export function MessagesVariants() {
  return (
    <div className="w-phone">
      <style>{workCss + css}</style>
      <header className="w-top">
        <span className="w-me" aria-hidden="true">
          <Avatar initials="SS" size={32} />
        </span>
        <h1>Messages</h1>
      </header>
      <p className="w-glance">
        <b>1 needs a reply</b> · all through the Handy number
      </p>
      <main className="w-body">
        <section className="w-sec hot" aria-label="Needs a reply">
          <h2 className="w-sechead">
            Needs a reply <i>{NEEDS_REPLY.length}</i>
          </h2>
          <div className="m-list">
            {NEEDS_REPLY.map((r) => (
              <RowLink key={r.id} r={r} />
            ))}
          </div>
        </section>
        <section className="w-sec" aria-label="All conversations">
          <h2 className="w-sechead">Everything else</h2>
          <div className="m-list">
            {OTHERS.map((r) => (
              <RowLink key={r.id} r={r} />
            ))}
          </div>
        </section>
      </main>
      <TabBar current="messages" work={2} />
    </div>
  );
}
