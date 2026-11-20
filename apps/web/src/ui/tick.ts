/**
 * The tape's sounds: a soft tick as it passes each mark, and a lower one when he lets go. Made by
 * the browser itself, so there is no file to load. The first sound waits for his first touch, as
 * every browser requires, and a phone on silent stays silent.
 */
type Kind = 'step' | 'set';

const SOUNDS: Record<Kind, { hertz: number; loud: number; seconds: number }> = {
  step: { hertz: 1900, loud: 0.035, seconds: 0.018 },
  set: { hertz: 880, loud: 0.09, seconds: 0.09 },
};

let audio: AudioContext | null = null;

export function tick(kind: Kind): void {
  try {
    const Context =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    audio ??= new Context();
    if (audio.state === 'suspended') void audio.resume();
    const { hertz, loud, seconds } = SOUNDS[kind];
    const at = audio.currentTime;
    const tone = audio.createOscillator();
    const level = audio.createGain();
    tone.type = 'triangle';
    tone.frequency.value = hertz;
    level.gain.setValueAtTime(loud, at);
    level.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    tone.connect(level).connect(audio.destination);
    tone.start(at);
    tone.stop(at + seconds + 0.01);
  } catch {
    // No sound here: the tape works without it.
  }
}
