/**
 * Extra or changed work found on site. The handyman records it in the page and says what is needed,
 * with words and photos if he likes, and never gives a time, a part or a price. Handy prices it,
 * asking him first when it cannot tell, or Ben does. He reads what changes, the time and his pay,
 * never the customer's price, and sends it to her.
 */
import {
  FOUND_WORK_MAX_PHOTOS,
  FOUND_WORK_VIDEO_MAX_BYTES,
  FOUND_WORK_VOICE_MAX_BYTES,
  JOB_PHOTO_MAX_BYTES,
  JOB_PHOTO_TYPE,
  type JobSheetExtraWork,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useRef, useState, type FormEvent } from 'react';
import { refusalOf, useJobFileUpload, usePost, useRoute } from '../api/hooks';
import type { UploadKind } from '../lib/files';
import { minutesLabel, plural } from '../lib/format';
import { VideoRecorder } from './VideoRecorder';
import { VoiceRecorder } from './VoiceRecorder';

/** How often the screen looks again while an extra is unanswered: Handy's price takes about a minute. */
const ANSWER_POLL_MS = 5_000;

export const refusalWords = (error: unknown): string => {
  const refusal = refusalOf(error);
  if (refusal === 'out_of_order') return 'Tap "I\'m here" first. If you have, read this again.';
  if (refusal === 'waiting_for_operator') return 'Ben is checking it. You do not need to send it.';
  return 'That did not go through. Try again.';
};

/** What he gives of a find: his video or a voice note in its place, and words and photos if he likes. */
export interface Found {
  videoId?: string;
  voiceId?: string;
  /** How long the voice note ran: what Handy's reading of it is metered by. */
  voiceSeconds?: number;
  description?: string;
  photoIds?: string[];
}

/** A find, given first or given again. Given again, whatever he leaves alone stands. */
export function Describe({
  jobId,
  again,
  autoRecord = false,
  allowVoice = false,
  hold = false,
  action,
  busy,
  error,
  onSubmit,
}: {
  jobId: string;
  again?: { words: string; photos: number };
  /** The camera opens at once: HandyCam's full-screen find. */
  autoRecord?: boolean;
  /** HandyCam's camera screen also offers Voice only, and is where a blocked camera ends up. */
  allowVoice?: boolean;
  /**
   * Nothing is uploaded here: what he records stays in the page, named by a local id, and goes to
   * `onSubmit` as files. HandyCam keeps it on the phone and sends it from there, with signal or not.
   */
  hold?: boolean;
  action: string;
  busy: boolean;
  error: unknown;
  onSubmit: (found: Found, done: () => void, kept: ReadonlyMap<string, File>) => void;
}) {
  const uploadNow = useJobFileUpload(jobId);
  const kept = useRef(new Map<string, File>());
  const upload: (file: File, kind: UploadKind) => Promise<{ documentId: string }> = hold
    ? async (file) => {
        const documentId = `kept:${kept.current.size}`;
        kept.current.set(documentId, file);
        return { documentId };
      }
    : uploadNow;
  const [videoId, setVideoId] = useState<string>();
  const [voice, setVoice] = useState<{ id: string; seconds: number }>();
  const [voiceOnly, setVoiceOnly] = useState(false);
  const [recording, setRecording] = useState(false);
  const [filming, setFilming] = useState(false);
  const [videoFailed, setVideoFailed] = useState<'too_long' | 'failed'>();
  // A recording is nowhere on the phone to pick again, so one that did not upload is held.
  const [unsent, setUnsent] = useState<File>();
  const [words, setWords] = useState(again?.words ?? '');
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [photoFailed, setPhotoFailed] = useState(false);
  const said = words.trim();
  const spoken = Boolean(videoId || voice);
  const given = again ? Boolean(spoken || photoIds.length || (said && said !== again.words)) : spoken;
  const ready = given && !recording && !filming && uploading === 0 && !busy;

  const send = async (file: File) => {
    setVideoId(undefined);
    setVideoFailed(undefined);
    setUnsent(undefined);
    if (file.size > FOUND_WORK_VIDEO_MAX_BYTES) {
      setVideoFailed('too_long');
      return;
    }
    setFilming(true);
    try {
      setVideoId((await upload(file, 'extra_work_video')).documentId);
    } catch {
      setUnsent(file);
      setVideoFailed('failed');
    } finally {
      setFilming(false);
    }
  };

  const sendVoice = async (made: { file: File; seconds: number }) => {
    setVoice(undefined);
    setVideoFailed(undefined);
    if (made.file.size > FOUND_WORK_VOICE_MAX_BYTES) {
      setVideoFailed('too_long');
      return;
    }
    setFilming(true);
    try {
      setVoice({ id: (await upload(made.file, 'extra_work_voice')).documentId, seconds: made.seconds });
    } catch {
      setVideoFailed('failed');
    } finally {
      setFilming(false);
    }
  };

  /** Camera and voice note are each other's way round: choosing one drops what the other made. */
  const choose = (voiceMode: boolean) => {
    setVoiceOnly(voiceMode);
    setRecording(false);
    setVideoId(undefined);
    setVoice(undefined);
    setUnsent(undefined);
    setVideoFailed(undefined);
  };

  const add = async (files: readonly File[]) => {
    let added = true;
    setPhotoFailed(false);
    const room = FOUND_WORK_MAX_PHOTOS - photoIds.length - uploading;
    for (const file of files.slice(0, room)) {
      // Kept on the phone, a photo the server would refuse must be refused here, while he can pick another.
      if (
        hold &&
        (!JOB_PHOTO_TYPE.test(file.type.toLowerCase()) || file.size === 0 || file.size > JOB_PHOTO_MAX_BYTES)
      ) {
        added = false;
        setPhotoFailed(true);
        continue;
      }
      setUploading((count) => count + 1);
      try {
        const stored = await upload(file, 'extra_work_photo');
        setPhotoIds((held) => [...held, stored.documentId]);
      } catch {
        added = false;
        setPhotoFailed(true);
      } finally {
        setUploading((count) => count - 1);
      }
    }
    return added;
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    onSubmit(
      {
        ...(videoId ? { videoId } : {}),
        ...(voice ? { voiceId: voice.id, voiceSeconds: voice.seconds } : {}),
        ...(said ? { description: said } : {}),
        ...(photoIds.length ? { photoIds } : {}),
      },
      () => {
        setVideoId(undefined);
        setVoice(undefined);
        setWords('');
        setPhotoIds([]);
      },
      kept.current,
    );
  };

  return (
    <form className="hs-stack" onSubmit={submit}>
      <p className="hs-tiny hs-mut" id={`video-hint-${jobId}`}>
        {again ? '' : 'Say what to add, change or leave out while you record. '}It stops itself at 3 minutes.
        {voiceOnly ? ' Only Handy listens to it.' : ' The customer can watch it.'}
      </p>
      {voiceOnly ? (
        <VoiceRecorder
          describedBy={`video-hint-${jobId}`}
          busy={filming}
          onStart={() => setRecording(true)}
          onEnd={(made) => {
            setRecording(false);
            if (made) void sendVoice(made);
          }}
        />
      ) : (
        <VideoRecorder
          label={again ? 'A new video, if it helps' : 'Video of the work'}
          describedBy={`video-hint-${jobId}`}
          busy={filming}
          autoStart={autoRecord}
          onStart={() => setRecording(true)}
          onEnd={(video) => {
            setRecording(false);
            if (video) void send(video);
          }}
        />
      )}
      {allowVoice && (
        <Button type="button" variant="ghost" disabled={filming} onClick={() => choose(!voiceOnly)}>
          {voiceOnly ? 'Use the camera' : 'Voice only'}
        </Button>
      )}
      {(videoId || voice || filming) && (
        <p role="status">
          {filming
            ? voiceOnly
              ? 'Adding the voice note'
              : 'Adding the video'
            : voiceOnly
              ? 'Voice note added'
              : 'Video added'}
        </p>
      )}
      {videoFailed && (
        <p role="alert">
          {videoFailed === 'too_long'
            ? 'That video is too long. Record a shorter one, about a minute.'
            : 'That video could not be added.'}
        </p>
      )}
      {unsent && (
        <Button type="button" variant="ghost" onClick={() => void send(unsent)}>
          Try adding it again
        </Button>
      )}
      <label className="hs-stack">
        Anything to add in words (optional)
        <textarea
          value={words}
          maxLength={1000}
          rows={2}
          onChange={(event) => setWords(event.target.value)}
          className="hs-field"
        />
      </label>
      <label className="hs-stack">
        Photos (optional)
        <input
          type="file"
          accept="image/*"
          multiple
          className="hs-field"
          disabled={photoIds.length + uploading >= FOUND_WORK_MAX_PHOTOS}
          onChange={(event) => {
            const input = event.target;
            // The choice stays named beside the count. Only a failed one is cleared, because picking
            // the same file again would otherwise raise no change.
            void add([...(input.files ?? [])]).then((added) => {
              if (!added) input.value = '';
            });
          }}
        />
      </label>
      {(photoIds.length > 0 || uploading > 0) && (
        <p role="status">
          {uploading > 0 ? 'Adding the photo' : `${plural(photoIds.length, 'photo')} added`}
        </p>
      )}
      {again && again.photos > 0 && <p className="hs-tiny hs-mut">New photos replace the ones you sent.</p>}
      {photoFailed && <p role="alert">That photo could not be added. Try it again.</p>}
      <p className="hs-tiny hs-mut">No time, parts or price to fill in</p>
      <Button type="submit" disabled={!ready} busy={busy}>
        {action}
      </Button>
      {error ? <p role="alert">{refusalWords(error)}</p> : null}
    </form>
  );
}

/** What Handy cannot tell from the video: he answers once, and the price follows. */
function Questions({ jobId, extra }: { jobId: string; extra: JobSheetExtraWork }) {
  const reply = usePost('jobExtraWorkReplies', { jobId }, ['jobSheet']);
  const questions = extra.questions ?? [];
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ''));
  const ready = questions.every((_, index) => answers[index]?.trim()) && !reply.isPending;
  return (
    <form
      className="hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          reply.mutate({ extraWorkId: extra.extraWorkId, answers: answers.map((answer) => answer.trim()) });
      }}
    >
      <b role="status">
        {questions.length === 1 ? 'One question' : `${questions.length} questions`} before the price
      </b>
      {questions.map((question, index) => (
        <label key={index} className="hs-stack">
          {question}
          <input
            value={answers[index] ?? ''}
            maxLength={500}
            onChange={(event) =>
              setAnswers((held) => held.map((was, at) => (at === index ? event.target.value : was)))
            }
            className="hs-field"
          />
        </label>
      ))}
      <Button type="submit" disabled={!ready} busy={reply.isPending}>
        Get the price
      </Button>
      {reply.isError && <p role="alert">{refusalWords(reply.error)}</p>}
    </form>
  );
}

const CHANGE_WORDS = { added: 'Add', changed: 'Change', removed: 'Take off' } as const;

function Priced({ priced }: { priced: NonNullable<JobSheetExtraWork['priced']> }) {
  const longer = priced.minutesChange >= 0;
  const more = priced.payChangePence >= 0;
  return (
    <>
      <ul aria-label="What changes" className="hs-stack">
        {priced.changes.map((change, index) => (
          <li key={index}>
            <b>{CHANGE_WORDS[change.change]}</b> · {change.title}
            {change.was && change.was !== change.title ? `, instead of ${change.was}` : ''}
            {change.change === 'removed' ? '' : ` · ${minutesLabel(change.minutes)}`}
          </li>
        ))}
      </ul>
      <div className="hs-card hs-times hs-times-two">
        <div>
          <div className="hs-tiny hs-mut">{longer ? 'Extra time' : 'Less time'}</div>
          <b>{minutesLabel(Math.abs(priced.minutesChange))}</b>
        </div>
        <div>
          <div className="hs-tiny hs-mut">{more ? 'Extra pay' : 'Less pay'}</div>
          <b>{formatPence(Math.abs(priced.payChangePence))}</b>
        </div>
      </div>
      {priced.parts.length > 0 && (
        <ul aria-label="Parts" className="hs-tiny">
          {priced.parts.map((part, index) => (
            <li key={index}>
              {part.quantity} × {part.name}
              {part.customerSupplies ? ' · customer supplies' : ''}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** What he gave, while he waits. */
function Given({ extra }: { extra: JobSheetExtraWork }) {
  const files = [
    ...(extra.hasVideo ? ['1 video'] : []),
    ...(extra.hasVoice ? ['1 voice note'] : []),
    ...(extra.photoCount > 0 ? [plural(extra.photoCount, 'photo')] : []),
  ];
  return (
    <>
      {extra.description && <p>{extra.description}</p>}
      {files.length > 0 && <p className="hs-tiny hs-mut">{files.join(', ')}</p>}
    </>
  );
}

/** The job's one unanswered extra, from his words to her answer. */
function Standing({ jobId, extra }: { jobId: string; extra: JobSheetExtraWork }) {
  const send = usePost('jobExtraWorkSend', { jobId }, ['jobSheet']);
  const notRight = usePost('jobExtraWorkNotRight', { jobId }, ['jobSheet']);
  const [correcting, setCorrecting] = useState(false);
  const { extraWorkId, status, priced } = extra;
  const waiting = 'Carry on with the agreed work. Nothing changes until she says yes.';

  if (status === 'asking')
    return (
      <div className="hs-stack">
        <Questions jobId={jobId} extra={extra} />
        <p>{waiting}</p>
      </div>
    );

  const neverPriced = [...(extra.gas ? ['gas'] : []), ...(extra.asbestos ? ['asbestos'] : [])];
  if (neverPriced.length > 0 && status === 'held')
    return (
      <div role="status" className="hs-stack">
        {extra.gas && <b>This needs a Gas Safe registered engineer</b>}
        {extra.gas?.safety && <p role="alert">{extra.gas.safety}</p>}
        {extra.asbestos && <b>Do not disturb the asbestos</b>}
        <p>Handy does not price {neverPriced.join(' or ')} work. Ben has been told.</p>
        <Given extra={extra} />
        <p>
          Leave the {neverPriced.join(' and ')} work alone.
          {/* Her yes never makes asbestos safe to disturb. */}
          {extra.asbestos ? '' : ' Nothing changes until she says yes.'}
        </p>
      </div>
    );

  if (status === 'pricing' || status === 'held')
    return (
      <div role="status" className="hs-stack">
        <b>
          {status === 'held'
            ? 'Ben is checking it'
            : extra.withBen
              ? 'Ben is pricing it'
              : 'Handy is pricing it'}
        </b>
        <Given extra={extra} />
        <p>{waiting}</p>
      </div>
    );

  if (status === 'proposed')
    return (
      <div role="status" className="hs-stack">
        <b>Sent. She has a fixed price to accept.</b>
        {priced ? <Priced priced={priced} /> : <Given extra={extra} />}
        <p>{waiting}</p>
      </div>
    );

  const correct = (found: Found) =>
    notRight.mutate({ extraWorkId, ...found }, { onSuccess: () => setCorrecting(false) });

  return (
    <div className="hs-stack">
      {priced && <Priced priced={priced} />}
      {correcting ? (
        <>
          <p>Say what is different. Handy prices it once more.</p>
          <Describe
            jobId={jobId}
            again={{ words: extra.description ?? '', photos: extra.photoCount }}
            action="Get the price again"
            busy={notRight.isPending}
            error={notRight.error}
            onSubmit={correct}
          />
          <Button type="button" variant="ghost" onClick={() => setCorrecting(false)}>
            Back
          </Button>
        </>
      ) : (
        <>
          <Button busy={send.isPending} onClick={() => send.mutate({ extraWorkId })}>
            Send to customer
          </Button>
          <Button
            variant="ghost"
            busy={notRight.isPending}
            onClick={() => (extra.canCorrect ? setCorrecting(true) : correct({}))}
          >
            That&rsquo;s not right
          </Button>
          {!extra.canCorrect && <p className="hs-tiny hs-mut">If it is still not right, Ben prices it.</p>}
          {send.isError && <p role="alert">{refusalWords(send.error)}</p>}
          {notRight.isError && <p role="alert">{refusalWords(notRight.error)}</p>}
        </>
      )}
    </div>
  );
}

export function FoundWork({ jobId, extra }: { jobId: string; extra: JobSheetExtraWork | undefined }) {
  const report = usePost('jobExtraWork', { jobId }, ['jobSheet']);
  useRoute('jobSheet', { jobId }, { refetchInterval: ANSWER_POLL_MS, enabled: extra !== undefined });
  return (
    <details className="hs-disc" open={extra !== undefined || undefined}>
      <summary>Extra or changed work</summary>
      {extra ? (
        <Standing key={extra.extraWorkId} jobId={jobId} extra={extra} />
      ) : (
        <Describe
          jobId={jobId}
          action="Get the price"
          busy={report.isPending}
          error={report.error}
          onSubmit={(found, done) => {
            if (found.videoId || found.voiceId) report.mutate(found, { onSuccess: done });
          }}
        />
      )}
    </details>
  );
}
