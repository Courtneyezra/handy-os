import { LEVEL_IDS, type CustomerCharacterView } from '@handy-os/contracts';
import { CHARACTER_NAMES, LEVEL_NAMES } from '@handy-os/domain';
import { useEffect, useRef, useState } from 'react';
import './customer-character.css';

/**
 * Where the character art lives. Each character has a calm, a worried and a happy picture; a missing
 * file falls back to the customer's initials, so the card never shows a broken picture.
 */
const artOf = (character: string, mood: 'calm' | 'worried' | 'happy') =>
  `/characters/${character}-${mood}.webp`;

export type Mood = 'calm' | 'worried' | 'happy';

/** Worried while the Stopcock's customer is unbooked and urgent; happy for a moment after a level up. */
export const moodOf = (view: CustomerCharacterView, leveledUp: boolean): Mood =>
  leveledUp ? 'happy' : view.character === 'stopcock' ? 'worried' : 'calm';

/**
 * The customer's tool character, animated here and nowhere else: it breathes and sways, and hops with a
 * toast when its level rises while the card is open. The reduce-motion setting stops all of it (the CSS).
 */
export function CharacterAvatar({
  view,
  initials,
  size = 44,
}: {
  view: CustomerCharacterView;
  initials: string;
  size?: number;
}) {
  const level = LEVEL_IDS.indexOf(view.level);
  const before = useRef(level);
  const [hop, setHop] = useState(false);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const rose = level > before.current;
    before.current = level;
    if (!rose) return;
    setHop(true);
    const done = setTimeout(() => setHop(false), 2200);
    return () => clearTimeout(done);
  }, [level]);
  const mood = moodOf(view, hop);
  return (
    <span
      className={`cc-avatar cc-${view.character}${hop ? ' cc-hop' : ''}`}
      style={{ width: size, height: size }}
      data-character={view.character}
      data-mood={mood}
    >
      {missing ? (
        <span className="dk-face" aria-hidden="true">
          {initials}
        </span>
      ) : (
        <img
          className="cc-art"
          src={artOf(view.character, mood)}
          alt={`${CHARACTER_NAMES[view.character]}, ${LEVEL_NAMES[view.level]}`}
          width={size}
          height={size}
          onError={() => setMissing(true)}
        />
      )}
      {hop && (
        <span className="cc-toast" role="status">
          {`Level up: ${LEVEL_NAMES[view.level]}`}
        </span>
      )}
    </span>
  );
}

/** The line for Ben under the money line: the character, the level and how to talk to this customer. */
export function CharacterLine({ view }: { view: CustomerCharacterView }) {
  const step = LEVEL_IDS.indexOf(view.level);
  return (
    <section className="cc-line" aria-label="Customer character">
      <p>
        <strong>{CHARACTER_NAMES[view.character]}</strong>
        <span className="cc-level">{` · ${LEVEL_NAMES[view.level]}`}</span>
        <span className="cc-pips" aria-hidden="true">
          {LEVEL_IDS.map((id, at) => (
            <i key={id} className={at <= step ? 'on' : ''} />
          ))}
        </span>
      </p>
      <p>{view.line}</p>
      <p className="dk-quiet">{`${view.because} ${view.jobsPaid === 1 ? '1 job paid.' : `${view.jobsPaid} jobs paid.`}`}</p>
    </section>
  );
}
