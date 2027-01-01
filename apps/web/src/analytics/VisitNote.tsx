/**
 * The line every customer page carries once visits are counted: what is counted, and the switch to
 * stop it. The same words as the public website's footer, in its look (small navy text on white).
 * Each customer view carries it beside its privacy link. It shows only on a build that counts (a key, and
 * the live build) and only on a customer page, so no staff screen ever shows it.
 */
import { useState } from 'react';
import { analyticsEnabled, countingChosenOff, isCustomerPage, setCountingOff } from './analytics';

/** The website's privacy page, which says what is counted and holds the switch: the app's address without its first label. */
function whatIsCounted(): string {
  const labels = window.location.hostname.split('.');
  return labels.length >= 3 ? `https://${labels.slice(1).join('.')}/privacy#counting` : '/privacy#counting';
}

export function VisitNote() {
  const [off, setOff] = useState(countingChosenOff);
  if (!analyticsEnabled() || !isCustomerPage(window.location.pathname)) return null;
  return (
    <p
      id="visit-note"
      style={{
        margin: '8px 0 0',
        padding: 0,
        textAlign: 'center',
        fontSize: 13,
        lineHeight: 1.6,
        color: '#1B2A4A',
        opacity: 0.75,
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
