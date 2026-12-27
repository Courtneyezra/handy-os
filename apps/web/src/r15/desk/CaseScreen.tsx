import { BandFrame } from '@handy-os/ui';
import './desk.css';
import { Actions, Facts, Fields } from './parts';
import type { CaseScreenProps } from './types';

/**
 * The case screen: one chat, several subjects. Each subject shows its own owner, due, next and closing
 * evidence, and each message sits under the subject it belongs to. Nothing here reads data.
 */
export function CaseScreen({ band, subjects, messages }: CaseScreenProps) {
  const index = new Map(subjects.map((s, i) => [s.id, i] as const));
  return (
    <div className="r15d-frame" data-screen="desk-case">
      <BandFrame headline={band}>
        <div className="r15d-case">
          <div className="r15d-subjects">
            {subjects.map((s, i) => (
              <article key={s.id} className="bk-card r15d-card" aria-label={s.title}>
                <div className="r15d-head">
                  <div>
                    <div className="bk-eyebrow">{s.kindLabel}</div>
                    <h2 className="bk-title">{s.title}</h2>
                  </div>
                  <span className={`r15d-state r15d-state-${s.state}`} data-subject={i}>
                    {s.stateLabel}
                  </span>
                </div>
                {s.facts ? <Facts facts={s.facts} /> : null}
                <Fields o={s} />
                <Actions o={s} />
              </article>
            ))}
          </div>
          <section className="bk-card r15d-card" aria-label="The chat, filed by job">
            <div className="bk-eyebrow">The chat, filed by job</div>
            <ol className="r15d-chat">
              {messages.map((m) => {
                const i = index.get(m.subjectId) ?? 0;
                return (
                  <li key={m.id} className="r15d-msg">
                    <time>{m.at}</time>
                    <span>
                      <b>{m.who}</b> {m.text}
                    </span>
                    <span className={`r15d-tag r15d-tag-${i % 2}`}>{subjects[i]?.title ?? ''}</span>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      </BandFrame>
    </div>
  );
}
