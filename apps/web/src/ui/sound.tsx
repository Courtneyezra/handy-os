/**
 * Sound on job videos: every video starts muted, and one tap on any speaker button turns sound on for
 * every video for the rest of this visit to the app; another tap turns it off again. Nothing is kept
 * past a reload.
 */
import { useSyncExternalStore } from 'react';

let soundOn = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether videos play with sound, for this app session. */
export function useSoundOn(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => soundOn,
    () => false,
  );
}

export function setSoundOn(on: boolean) {
  soundOn = on;
  for (const listener of listeners) listener();
}

/** The speaker button at the bottom right of a video. `onUnmute` lets a paused video start with its sound. */
export function SoundButton({ onUnmute, className }: { onUnmute?: () => void; className?: string }) {
  const on = useSoundOn();
  return (
    <button
      type="button"
      className={`hs-sound${className ? ` ${className}` : ''}`}
      aria-label={on ? 'Turn sound off' : 'Turn sound on'}
      aria-pressed={on}
      onClick={(event) => {
        event.stopPropagation();
        setSoundOn(!on);
        if (!on) onUnmute?.();
      }}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M11 5L6 9H2v6h4l5 4V5z" />
        {on ? <path d="M15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14" /> : <path d="M23 9l-6 6M17 9l6 6" />}
      </svg>
    </button>
  );
}
