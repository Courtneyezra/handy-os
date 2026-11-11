/** Real job media. Quote lines have no photo association yet, so these are labelled as job photos. */
import { OutlineIcon, RoundButton, Sheet } from '@handy-os/ui';
import { useState } from 'react';

export function QuotePhotos({
  photos,
}: {
  photos: readonly { url: string; label: string; kind: 'photo' | 'video' }[];
}) {
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const photo = photos[Math.min(at, Math.max(0, photos.length - 1))];
  // No media at all: nothing to show. The no-photos banner above the card says so and asks for them.
  if (!photo) return null;
  const unavailable = failed.includes(photo.url);
  return (
    <>
      <div className="hq-photos">
        <div className="hq-media-viewport">
          {!unavailable && (
            <>
              {photo.kind === 'video' ? (
                <video
                  className="hq-photo"
                  src={photo.url}
                  controls
                  muted
                  playsInline
                  preload="metadata"
                  aria-label={photo.label}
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
              <video src={photo.url} controls playsInline aria-label={photo.label} />
            ) : (
              <img src={photo.url} alt={photo.label} />
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
