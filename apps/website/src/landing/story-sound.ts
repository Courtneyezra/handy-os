/**
 * The story's nine sounds, made in the browser with the Web Audio API. They imitate the character of a
 * phone's alerts (glassy for the iPhone style, softer for Android) without copying any recording:
 * the phone makers own theirs, and a web page cannot reach a phone's own.
 */
export type StoryTone = 'in' | 'night' | 'out' | 'handy' | 'tap' | 'done' | 'over' | 'relief';

export interface StorySound {
  /** Turns sound on or off. The first turn on creates the audio context, which needs the visitor's press. */
  enable(on: boolean): void;
  isOn(): boolean;
  /** Plays a tone when sound is on; `style` picks the incoming-message tone. */
  play(tone: StoryTone, style: 'ios' | 'android'): void;
}

export function createStorySound(): StorySound {
  let ctx: AudioContext | null = null;
  let on = false;
  let bus: GainNode | null = null;

  // Everything goes through one gain stage with a short low-passed echo, so the tones sound like a
  // phone speaker in a room rather than a bare oscillator.
  function master(audio: AudioContext): GainNode {
    if (bus) return bus;
    const input = audio.createGain();
    const delay = audio.createDelay();
    const feedback = audio.createGain();
    const lowpass = audio.createBiquadFilter();
    const wet = audio.createGain();
    delay.delayTime.value = 0.11;
    feedback.gain.value = 0.28;
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 2600;
    wet.gain.value = 0.35;
    input.connect(audio.destination);
    input.connect(delay);
    delay.connect(lowpass);
    lowpass.connect(feedback);
    feedback.connect(delay);
    lowpass.connect(wet);
    wet.connect(audio.destination);
    bus = input;
    return input;
  }

  function envelope(gain: AudioParam, at: number, length: number, peak: number): void {
    gain.setValueAtTime(0, at);
    gain.linearRampToValueAtTime(peak * 2, at + 0.005);
    gain.exponentialRampToValueAtTime(0.0001, at + length);
  }

  function plain(
    audio: AudioContext,
    hz: number,
    at: number,
    length: number,
    type: OscillatorType,
    peak: number,
  ) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = hz;
    envelope(gain.gain, at, length, peak);
    osc.connect(gain);
    gain.connect(master(audio));
    osc.start(at);
    osc.stop(at + length + 0.05);
  }

  // A bell: a sine whose pitch is bent by a second oscillator, which gives the glassy strike.
  function bell(
    audio: AudioContext,
    hz: number,
    at: number,
    length: number,
    peak: number,
    ratio: number,
    depth: number,
  ) {
    const carrier = audio.createOscillator();
    const modulator = audio.createOscillator();
    const bend = audio.createGain();
    const gain = audio.createGain();
    carrier.frequency.value = hz;
    modulator.frequency.value = hz * ratio;
    bend.gain.setValueAtTime(hz * depth, at);
    bend.gain.exponentialRampToValueAtTime(hz * depth * 0.02 + 1, at + length * 0.5);
    modulator.connect(bend);
    bend.connect(carrier.frequency);
    envelope(gain.gain, at, length, peak);
    carrier.connect(gain);
    gain.connect(master(audio));
    carrier.start(at);
    modulator.start(at);
    carrier.stop(at + length + 0.05);
    modulator.stop(at + length + 0.05);
  }

  function pad(audio: AudioContext, hz: number, at: number, length: number, peak: number) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain);
    gain.connect(master(audio));
    osc.start(at);
    osc.stop(at + length + 0.05);
  }

  function noise(audio: AudioContext, at: number, length: number, from: number, to: number, peak: number) {
    const frames = Math.floor(audio.sampleRate * length);
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    const source = audio.createBufferSource();
    const band = audio.createBiquadFilter();
    const gain = audio.createGain();
    source.buffer = buffer;
    band.type = 'bandpass';
    band.Q.value = 1.2;
    band.frequency.setValueAtTime(from, at);
    band.frequency.exponentialRampToValueAtTime(to, at + length);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak * 2, at + length * 0.3);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    source.connect(band);
    band.connect(gain);
    gain.connect(master(audio));
    source.start(at);
    source.stop(at + length + 0.02);
  }

  function enable(next: boolean): void {
    on = next;
    if (!next) return;
    try {
      if (!ctx) {
        const Audio =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Audio) ctx = new Audio();
      }
      if (ctx?.state === 'suspended') void ctx.resume();
    } catch {
      // A browser without audio keeps the story silent.
    }
  }

  function play(tone: StoryTone, style: 'ios' | 'android'): void {
    if (!on || !ctx) return;
    try {
      const at = ctx.currentTime + 0.01;
      switch (tone) {
        case 'in':
          if (style === 'ios') {
            bell(ctx, 1661, at, 0.55, 0.11, 3.5, 1.2);
            bell(ctx, 2217, at + 0.1, 0.75, 0.1, 3.5, 1.2);
          } else {
            bell(ctx, 988, at, 0.35, 0.14, 4, 2.5);
            bell(ctx, 1319, at + 0.08, 0.45, 0.13, 4, 2.5);
          }
          break;
        case 'night':
          plain(ctx, 150, at, 0.18, 'square', 0.035);
          plain(ctx, 150, at + 0.26, 0.18, 'square', 0.035);
          break;
        case 'out':
          noise(ctx, at, 0.28, 500, 3200, 0.09);
          break;
        case 'handy':
          bell(ctx, 784, at, 0.6, 0.13, 2, 1);
          bell(ctx, 1175, at + 0.12, 0.8, 0.12, 2, 1);
          break;
        case 'tap':
          noise(ctx, at, 0.03, 2500, 2600, 0.12);
          plain(ctx, 1800, at, 0.05, 'sine', 0.05);
          break;
        case 'done':
          [1047, 1319, 1568].forEach((hz, i) => bell(ctx!, hz, at + i * 0.11, 0.7, 0.12, 3.5, 0.8));
          break;
        case 'over':
          [0, 0.13, 0.26, 0.39].forEach((offset) => plain(ctx!, 150, at + offset, 0.1, 'square', 0.04));
          bell(ctx, 988, at + 0.05, 0.4, 0.08, 4, 2.5);
          bell(ctx, 1046, at + 0.2, 0.4, 0.08, 4, 2.5);
          break;
        case 'relief':
          noise(ctx, at, 1.1, 2600, 350, 0.05);
          [262, 330, 392, 523, 659].forEach((hz, i) => pad(ctx!, hz, at + 0.15 + i * 0.05, 2.6, 0.035));
          bell(ctx, 1568, at + 0.5, 1.2, 0.05, 2, 0.6);
          break;
      }
    } catch {
      // A sound that fails to play is not worth stopping the story for.
    }
  }

  return { enable, isOn: () => on, play };
}
