/**
 * A video recorded in the page: the camera opens, he records and stops, watches it back if he likes,
 * and the clip is handed over. There is no file to choose.
 */
import { FOUND_WORK_VIDEO_MAX_SECONDS } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import { minutesAndSeconds } from '../lib/format';

/**
 * In order of how widely the result plays, since the customer watches the clip as recorded. H.264 with
 * AAC is named first: asked only for MP4, a browser may put in sound that older iPhones do not play.
 */
const TYPES = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];

/** Bits a second. At these the longest recording stays well under the largest video taken. */
export const VIDEO_BITRATE = 2_500_000;
export const AUDIO_BITRATE = 96_000;

const CAMERA: MediaStreamConstraints = {
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: true,
};

const PROBLEMS = {
  refused:
    'The camera or microphone is blocked. Open your phone\u2019s Settings and allow both for this site: on an iPhone, Settings, Safari, Camera and Microphone, or Settings, Handy if it is on your Home Screen; on Android, the lock beside the address, Permissions. Then record again.',
  unsupported: 'This browser cannot record video. Open this page in Safari or Chrome.',
  failed: 'The video could not be recorded. Try again.',
} as const;

const release = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export function VideoRecorder({
  label,
  describedBy,
  busy,
  maxSeconds = FOUND_WORK_VIDEO_MAX_SECONDS,
  autoStart = false,
  onStart,
  onEnd,
}: {
  label: string;
  describedBy: string;
  /** The last clip is still on its way: nothing new is recorded over it. */
  busy: boolean;
  /** The longest clip; the recording stops itself there. */
  maxSeconds?: number;
  /** Opens the camera and records as the page opens: HandyCam is the tap that asked for it. */
  autoStart?: boolean;
  onStart: () => void;
  /** The clip, or null when nothing was recorded. */
  onEnd: (video: File | null) => void;
}) {
  const [state, setState] = useState<'idle' | 'opening' | 'recording'>('idle');
  const [problem, setProblem] = useState<keyof typeof PROBLEMS>();
  const [seconds, setSeconds] = useState(0);
  const [clip, setClip] = useState<string>();
  const preview = useRef<HTMLVideoElement>(null);
  const running = useRef<{ recorder: MediaRecorder; stream: MediaStream } | null>(null);
  const shown = useRef(true);

  const stop = () => {
    const recorder = running.current?.recorder;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  };

  // Leaving the page must not leave the camera on.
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

  const autoStarted = useRef(false);
  useEffect(() => {
    // A ref, not the effect's run: development mounts an effect twice and would open two cameras.
    if (autoStart && !autoStarted.current) {
      autoStarted.current = true;
      void record();
    }
  }, []);

  useEffect(() => () => void (clip && URL.revokeObjectURL(clip)), [clip]);

  useEffect(() => {
    if (state !== 'recording') return;
    if (preview.current && running.current) preview.current.srcObject = running.current.stream;
    // Read from the clock: a tab in the background is given fewer ticks.
    const began = Date.now();
    const tick = setInterval(() => {
      const passed = Math.floor((Date.now() - began) / 1000);
      setSeconds(Math.min(passed, maxSeconds));
      if (passed >= maxSeconds) stop();
    }, 250);
    return () => clearInterval(tick);
  }, [state]);

  const end = (video: File | null) => {
    running.current = null;
    setState('idle');
    if (!video) setProblem('failed');
    else setClip(URL.createObjectURL(video));
    onEnd(video);
  };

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
      stream = await navigator.mediaDevices.getUserMedia(CAMERA);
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
    try {
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: VIDEO_BITRATE,
        audioBitsPerSecond: AUDIO_BITRATE,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      // Reached by Stop, by the time limit, and when the phone takes the camera away.
      recorder.onstop = () => {
        release(stream);
        // The upload takes a plain type: the codecs a recorder adds to it are left off.
        const type = (recorder.mimeType || mimeType || 'video/mp4').split(';')[0]!;
        const name = type === 'video/webm' ? 'extra-work.webm' : 'extra-work.mp4';
        end(chunks.length ? new File(chunks, name, { type }) : null);
      };
      running.current = { recorder, stream };
      // In pieces, so what was recorded survives a recording that is cut off.
      recorder.start(1000);
    } catch {
      release(stream);
      end(null);
      return;
    }
    setSeconds(0);
    setState('recording');
  };

  return (
    <div role="group" aria-label={label} aria-describedby={describedBy} className="hs-stack">
      <span>{label}</span>
      {state === 'recording' ? (
        <>
          <video
            key="camera"
            ref={preview}
            className="hs-work-video"
            aria-label="Camera preview"
            autoPlay
            muted
            playsInline
          />
          <p role="status">
            Recording {minutesAndSeconds(seconds)} of {minutesAndSeconds(maxSeconds)}
          </p>
          <Button type="button" onClick={stop}>
            Stop recording
          </Button>
        </>
      ) : (
        <>
          {clip && (
            <video
              key="clip"
              src={clip}
              className="hs-work-video"
              aria-label="Your recording"
              controls
              playsInline
            />
          )}
          <Button
            type="button"
            variant="ghost"
            busy={state === 'opening'}
            disabled={busy}
            onClick={() => void record()}
          >
            {clip ? 'Record again' : 'Record video'}
          </Button>
        </>
      )}
      {problem && <p role="alert">{PROBLEMS[problem]}</p>}
    </div>
  );
}
