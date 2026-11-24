/**
 * The tape's sounds: a soft tick as it passes each mark, and a lower one when he lets go. Made by
 * the browser itself, so there is no file to load. The first sound waits for his first touch, as
 * every browser requires. They are on by default and do not follow the video sound button.
 */
type Kind = 'step' | 'set';

const SOUNDS: Record<Kind, { hertz: number; loud: number; seconds: number }> = {
  step: { hertz: 1900, loud: 0.035, seconds: 0.018 },
  set: { hertz: 880, loud: 0.09, seconds: 0.09 },
};

let audio: AudioContext | null = null;

function context(): AudioContext | null {
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  if (!audio) {
    // On an iPhone a web page's sounds follow the ringer switch, and are heard on silent only while
    // a video is playing with its sound on. Saying these are playback sounds makes them the app's
    // own: heard whatever the switch says, and whether or not a video has its sound on. Where the
    // browser has no such setting, nothing changes.
    try {
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
    } catch {
      // Not allowed here: the sounds keep following the ringer switch.
    }
    audio = new Context();
  }
  if (audio.state === 'suspended') void audio.resume();
  return audio;
}

/** One soft note: where it starts, how high, how loud and how long it rings. */
function note(on: AudioContext, at: number, hertz: number, loud: number, seconds: number): void {
  const tone = on.createOscillator();
  const level = on.createGain();
  tone.type = 'triangle';
  tone.frequency.value = hertz;
  level.gain.setValueAtTime(0.0001, at);
  level.gain.exponentialRampToValueAtTime(loud, at + 0.012);
  level.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  tone.connect(level).connect(on.destination);
  tone.start(at);
  tone.stop(at + seconds + 0.02);
}

export function tick(kind: Kind): void {
  try {
    const on = context();
    if (!on) return;
    const { hertz, loud, seconds } = SOUNDS[kind];
    note(on, on.currentTime, hertz, loud, seconds);
  } catch {
    // No sound here: the tape works without it.
  }
}

/**
 * A job is timed, every line of it: two rising notes. When his time landed close to the real one, a
 * third, brighter note on top. The sound he hears is the result, so it is worth listening for.
 */
export function chime(close: boolean): void {
  try {
    const on = context();
    if (!on) return;
    const at = on.currentTime + 0.05;
    note(on, at, 659.25, 0.1, 0.22);
    note(on, at + 0.11, 880, 0.1, 0.3);
    if (close) note(on, at + 0.24, 1318.5, 0.11, 0.5);
  } catch {
    // No sound here.
  }
}
