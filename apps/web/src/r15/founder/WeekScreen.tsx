import { BandFrame } from '@handy-os/ui';
import './founder.css';
import { Untouched } from './parts';
import type { WeekScreenProps } from './types';

/** The founder's week page: the band says the week in one line over a few figures and the untouched share. */
export function WeekScreen({ band, figures, untouched, powersLine, powersLink }: WeekScreenProps) {
  return (
    <div className="r15f-frame" data-screen="founder-week">
      <BandFrame headline={band}>
        <div className="r15f-canvas">
          <div className="r15f-main">
            <ul className="r15f-figures">
              {figures.map((figure) => (
                <li key={figure.label} className={`r15f-figure${figure.lit ? ' r15f-lit' : ''}`}>
                  <span className="bk-eyebrow">{figure.label}</span>
                  <b>{figure.value}</b>
                  <span className="r15f-note">{figure.note}</span>
                </li>
              ))}
            </ul>
            <section className="bk-card r15f-card" aria-label="Money powers">
              <div className="bk-eyebrow">Money powers</div>
              <p>{powersLine}</p>
              <span className="r15f-go">{powersLink}</span>
            </section>
          </div>
          <aside className="r15f-side">
            <Untouched share={untouched} />
          </aside>
        </div>
      </BandFrame>
    </div>
  );
}
