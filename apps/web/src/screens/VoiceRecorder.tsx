/**
 * A voice note recorded in the page, for a handyman who cannot or would rather not film: the
 * microphone opens, he speaks and stops, listens back if he likes, and the note is handed over with
 * the seconds it ran. Handy reads it into the same words a video's speech gives.
 */
import { FOUND_WORK_VOICE_MAX_SECONDS } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import { minutesAndSeconds } from '../lib/format';

/** Safari records mp4 audio and Chrome webm; the reader takes both. */
const TYPES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

const PROBLEMS = {
  refused:
    'The microphone is blocked. Open your phone’s Settings and allow it for this site: on an iPhone, Settings, Safari, Microphone, or Settings, Handy if it is on your Home Screen; on Android, the lock beside the address, Permissions. Then record again.',
  unsupported: 'This browser cannot record sound. Open this page in Safari or Chrome.',
  failed: 'The voice note could not be recorded. Try again.',
} as const;

const release = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export function VoiceRecorder({
  describedBy,
  busy,
  onStart,
  onEnd,
}: {
  describedBy: string;
  /** The last note is still on its way: nothing new is recorded over it. */
  busy: boolean;
  onStart: () => void;
  /** The note and its length in seconds, or null when nothing was recorded. */
  onEnd: (note: { file: File; seconds: number } | null) => void;
}) {
  const [state, setState] = useState<'idle' | 'opening' | 'recording'>('idle');
  const [problem, setProblem] = useState<keyof typeof PROBLEMS>();
  const [seconds, setSeconds] = useState(0);
  const [note, setNote] = useState<string>();
  const running = useRef<{ recorder: MediaRecorder; stream: MediaStream; began: number } | null>(null);
  const shown = useRef(true);

  const stop = () => {
    const recorder = running.current?.recorder;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  };

  // Leaving the page must not leave the microphone on.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      const held = running.current;
      if (!held) return;
      held.recorder.onstop = null;
      stop();
      release(held.stream);
    };
  }, []);

  useEffect(() => () => void (note && URL.revokeObjectURL(note)), [note]);

  useEffect(() => {
    if (state !== 'recording') return;
    // Read from the clock: a tab in the background is given fewer ticks.
    const began = Date.now();
    const tick = setInterval(() => {
      const passed = Math.floor((Date.now() - began) / 1000);
      setSeconds(Math.min(passed, FOUND_WORK_VOICE_MAX_SECONDS));
      if (passed >= FOUND_WORK_VOICE_MAX_SECONDS) stop();
    }, 250);
    return () => clearInterval(tick);
  }, [state]);

  const record = async () => {
    setProblem(undefined);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setProblem('unsupported');
      return;
    }
    setState('opening');
    onStart();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setState('idle');
      const name = error instanceof Error ? error.name : '';
      setProblem(name === 'NotAllowedError' || name === 'SecurityError' ? 'refused' : 'failed');
      onEnd(null);
      return;
    }
    if (!shown.current) {
      release(stream);
      return;
    }
    const finish = (made: { file: File; seconds: number } | null) => {
      running.current = null;
      setState('idle');
      if (made) setNote(URL.createObjectURL(made.file));
      else setProblem('failed');
      onEnd(made);
    };
    try {
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      // Reached by Stop, by the time limit, and when the phone takes the microphone away.
      recorder.onstop = () => {
        release(stream);
        // The upload takes a plain type: the codecs a recorder adds to it are left off.
        const type = (recorder.mimeType || mimeType || 'audio/mp4').split(';')[0]!;
        const ran = Math.round((Date.now() - running.current!.began) / 1000);
        finish(
          chunks.length
            ? {
                file: new File(chunks, type === 'audio/webm' ? 'extra-work.webm' : 'extra-work.m4a', {
                  type,
                }),
                // The length is metered, so it is never zero and never more than was allowed.
                seconds: Math.min(Math.max(ran, 1), FOUND_WORK_VOICE_MAX_SECONDS),
              }
            : null,
        );
      };
      running.current = { recorder, stream, began: Date.now() };
      // In pieces, so what was recorded survives a recording that is cut off.
      recorder.start(1000);
    } catch {
      release(stream);
      finish(null);
      return;
    }
    setSeconds(0);
    setState('recording');
  };

  return (
    <div role="group" aria-label="Voice note" aria-describedby={describedBy} className="hs-stack">
      {state === 'recording' ? (
        <>
          <p role="status">
            Recording {minutesAndSeconds(seconds)} of {minutesAndSeconds(FOUND_WORK_VOICE_MAX_SECONDS)}
          </p>
          <Button type="button" onClick={stop}>
            Stop recording
          </Button>
        </>
      ) : (
        <>
          {note && <audio src={note} aria-label="Your voice note" controls />}
          <Button
            type="button"
            variant="ghost"
            busy={state === 'opening'}
            disabled={busy}
            onClick={() => void record()}
          >
            {note ? 'Record again' : 'Record voice note'}
          </Button>
        </>
      )}
      {problem && <p role="alert">{PROBLEMS[problem]}</p>}
    </div>
  );
}
