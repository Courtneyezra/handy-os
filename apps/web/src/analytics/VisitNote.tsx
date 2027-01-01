/**
 * The line every customer page carries once visits are counted: what is counted, and the switch to
 * stop it. The same words as the public website's footer, in its look (small navy text on white).
 * It shows only when the build has a PostHog key, so staging, which has none, shows nothing.
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { analyticsEnabled, countingChosenOff, setCountingOff } from './analytics';

/** The website's privacy page, which says what is counted: the app's address without its first label. */
function whatIsCounted(): string {
  const labels = window.location.hostname.split('.');
  return labels.length >= 3 ? `https://${labels.slice(1).join('.')}/privacy` : '/privacy';
}

export function VisitNote() {
  const [off, setOff] = useState(countingChosenOff);
  if (!analyticsEnabled()) return null;
  return (
    <p
      id="visit-note"
      style={{
        margin: 0,
        padding: '14px 16px 20px',
        textAlign: 'center',
        fontSize: 13,
        lineHeight: 1.6,
        color: '#1B2A4A',
        opacity: 0.75,
        background: '#fff',
        fontFamily: 'inherit',
      }}
    >
      We count visits to this page, without recording your screen, to see which pages help.{' '}
      <a href={whatIsCounted()} style={{ color: 'inherit', textDecoration: 'underline' }}>
        What is counted
      </a>{' '}
      &middot;{' '}
      <button
        type="button"
        onClick={() => {
          setCountingOff(!off);
          setOff(!off);
        }}
        style={{
          background: 'none',
          border: 0,
          padding: 0,
          font: 'inherit',
          color: 'inherit',
          textDecoration: 'underline',
          cursor: 'pointer',
        }}
      >
        {off ? 'Count my visits again' : 'Stop counting my visits'}
      </button>
    </p>
  );
}

/** Put the line under the page, in a place of its own so no customer page has to carry it. */
export function mountVisitNote(): void {
  if (!analyticsEnabled()) return;
  const host = document.createElement('div');
  document.body.appendChild(host);
  createRoot(host).render(<VisitNote />);
}
