/** Real job media. Quote lines have no photo association yet, so these are labelled as job photos. */
import type { JobCategory } from '@handy-os/contracts';
import { OutlineIcon, RoundButton, Sheet } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CategoryIcon } from '../quote/CategoryIcon';
import { SoundButton, setSoundOn, useSoundOn } from '../ui/sound';

export function QuotePhotos({
  photos,
  category,
  empty,
  fromDescription = false,
}: {
  photos: readonly { url: string; label: string; kind: 'photo' | 'video'; poster?: string }[];
  /** The job category, whose icon fills the same space when there is no photo or video. */
  category?: JobCategory | undefined;
  /** His ask for photos, when he is quoting from the description: it goes under the icon, with the words. */
  empty?: ReactNode;
  /** He is quoting from her description: with no media, the space says so. */
  fromDescription?: boolean;
}) {
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const photo = photos[Math.min(at, Math.max(0, photos.length - 1))];
  const soundOn = useSoundOn();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) video.current.muted = !soundOn;
  }, [soundOn, photo?.url]);
  // No media at all: the space stays the same size and shows the job's category icon instead.
  if (!photo)
    return empty || fromDescription ? (
      <section className="hq-photos" aria-label="No photos">
        <div className="hq-media-viewport hq-media-empty">
          <CategoryIcon category={category} className="hq-job-icon" strokeWidth={1.5} />
          <p className="hq-empty-words">No photos – quoting from description</p>
          {empty}
        </div>
      </section>
    ) : (
      <div className="hq-photos">
        <div className="hq-media-viewport hq-media-empty">
          <CategoryIcon category={category} className="hq-job-icon" strokeWidth={1.5} />
        </div>
      </div>
    );
  const unavailable = failed.includes(photo.url);
  return (
    <>
      <div className="hq-photos">
        <div className="hq-media-viewport">
          {!unavailable && (
            <>
              {photo.kind === 'video' ? (
                <video
                  ref={video}
                  className="hq-photo"
                  src={photo.url}
                  poster={photo.poster}
                  controls
                  muted={!soundOn}
                  playsInline
                  preload="metadata"
                  aria-label={photo.label}
                  // Its own mute control is the same switch as the speaker.
                  onVolumeChange={(event) => setSoundOn(!event.currentTarget.muted)}
                  onError={() => setFailed((current) => [...current, photo.url])}
                />
              ) : (
                <>
                  <img className="hq-blur" src={photo.url} alt="" aria-hidden="true" />
                  <img
                    className="hq-photo"
                    src={photo.url}
                    alt={photo.label}
                    onError={() => setFailed((current) => [...current, photo.url])}
                  />
                </>
              )}
            </>
          )}
          {unavailable && <p className="hq-no-photo">Photo unavailable</p>}
          {!unavailable && photo.kind === 'video' && <SoundButton className="hq-sound" />}
        </div>
        {!unavailable && (
          <RoundButton
            className="hq-expand"
            aria-label={`Full screen: ${photo.label}`}
            onClick={() => setOpen(true)}
          >
            <OutlineIcon>
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
            </OutlineIcon>
          </RoundButton>
        )}
        {photos.length > 1 && (
          <>
            <button
              type="button"
              className="hq-photo-step previous"
              aria-label="Previous job photo"
              disabled={at === 0}
              onClick={() => setAt(at - 1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="hq-photo-step next"
              aria-label="Next job photo"
              disabled={at >= photos.length - 1}
              onClick={() => setAt(at + 1)}
            >
              ›
            </button>
            <span className="hq-photo-bars" aria-hidden="true">
              {photos.map((item, i) => (
                <i key={item.url} className={i <= at ? 'on' : ''} />
              ))}
            </span>
          </>
        )}
        <span className="hq-photo-label">Job {photo.kind === 'video' ? 'video' : 'photos'}</span>
        <span className="hs-sr" role="status">
          Job photo {at + 1} of {photos.length}
        </span>
      </div>
      {open && (
        <Sheet title={photo.label} onClose={() => setOpen(false)}>
          <div className="hq-full-photo">
            {photo.kind === 'video' ? (
              <video
                src={photo.url}
                poster={photo.poster}
                controls
                muted={!soundOn}
                playsInline
                aria-label={photo.label}
              />
            ) : (
              <img src={photo.url} alt={photo.label} />
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
