import { BandFrame } from '@handy-os/ui';
import './desk.css';
import { Actions, Facts, Fields } from './parts';
import type { DeskObligation, OperateScreenProps } from './types';

function LeadCard({ o, position }: { o: DeskObligation; position: string }) {
  return (
    <article className="bk-card r15d-card" aria-label={o.title}>
      <div className="bk-eyebrow">{`${o.kindLabel} · ${position}`}</div>
      <h2 className="bk-title">{o.title}</h2>
      {o.meta ? <p className="r15d-meta">{o.meta}</p> : null}
      {o.quote ? <p className="r15d-quote">“{o.quote}”</p> : null}
      {o.facts ? <Facts facts={o.facts} /> : null}
      <Fields o={o} />
      {o.handyPaused || o.suggestionHidden ? (
        <p className="r15d-note">
          {[
            o.handyPaused ? 'Handy’s replies in this chat are paused.' : null,
            o.suggestionHidden ? 'Handy’s own suggestion stays hidden until you record a decision.' : null,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : null}
      {o.note ? <p className="r15d-note">{o.note}</p> : null}
      <Actions o={o} />
    </article>
  );
}

function OneLine({ o, position }: { o: DeskObligation; position: string }) {
  return (
    <article className="bk-card r15d-card r15d-line" aria-label={o.title}>
      <div>
        <div className="bk-eyebrow">{`${o.kindLabel} · ${position}`}</div>
        <h3 className="r15d-line-title">{o.title}</h3>
      </div>
      <span className="r15d-go">{o.state === 'closed' ? 'Open ›' : 'After this ›'}</span>
    </article>
  );
}

/**
 * Desk Operate: only the obligations a person is accountable for. The first is the lead, drawn open;
 * the rest take one line, so the layout follows the moment. Nothing here reads data.
 */
export function OperateScreen({ band, obligations, tiles, handyDid, handyDidLink }: OperateScreenProps) {
  const mine = obligations.filter((o) => o.accountable.kind === 'person');
  const [lead, ...rest] = mine;
  const open = mine.filter((o) => o.state !== 'closed');
  return (
    <div className="r15d-frame" data-screen="desk-operate">
      <BandFrame headline={band}>
        <div className="r15d-canvas">
          <div className="r15d-main">
            {lead ? (
              <LeadCard o={lead} position={lead.state === 'closed' ? 'closed' : `1 of ${open.length}`} />
            ) : null}
            {rest.map((o, index) => (
              <OneLine
                key={o.id}
                o={o}
                position={o.state === 'closed' ? 'closed overnight' : `${index + 2} of ${open.length}`}
              />
            ))}
          </div>
          <aside className="r15d-side">
            <ul className="r15d-tiles">
              {tiles.map((tile) => (
                <li key={tile.label} className={`r15d-tile${tile.lit && tile.count > 0 ? ' r15d-lit' : ''}`}>
                  <b>{tile.count}</b>
                  <span>{tile.label}</span>
                </li>
              ))}
            </ul>
            <section className="bk-card r15d-card" aria-label="Handy did">
              <div className="bk-eyebrow">Handy did · sample</div>
              <ul className="r15d-list">
                {handyDid.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <span className="r15d-go">{handyDidLink}</span>
            </section>
          </aside>
        </div>
      </BandFrame>
    </div>
  );
}
