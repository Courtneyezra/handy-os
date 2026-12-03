import { useEffect, useRef, useState } from 'react';
import { Play, Volume2 } from 'lucide-react';
import { useLanding } from './context';

interface Reel {
  src: string;
  poster?: string;
  caption: string;
}

/**
 * A clip that plays muted while it is on screen. Nothing of it loads until it is near the screen, and
 * a visitor who asks for less motion gets the still picture until they press play.
 */
function ReelCard({ reel, sound, onSound }: { reel: Reel; sound: boolean; onSound: (on: boolean) => void }) {
  const card = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const loads = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '300px' },
    );
    const plays = new IntersectionObserver((entries) => setOnScreen(entries[0]?.isIntersecting ?? false), {
      threshold: 0.25,
    });
    loads.observe(el);
    plays.observe(el);
    return () => {
      loads.disconnect();
      plays.disconnect();
    };
  }, []);

  useEffect(() => {
    const clip = video.current;
    if (!clip || !near) return;
    // React writes `muted` as an attribute only, and a browser starts a clip by itself only when the
    // property is set.
    clip.muted = !sound;
    if (!onScreen) {
      clip.pause();
      return;
    }
    if (!sound && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const play = (): void => {
      clip.play().catch(() => {
        // The browser refused to start it by itself: the play button is there for that.
      });
    };
    if (clip.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) play();
    else clip.addEventListener('canplay', play, { once: true });
    return () => clip.removeEventListener('canplay', play);
  }, [near, onScreen, sound]);

  const playWithSound = (): void => {
    onSound(true);
    const clip = video.current;
    if (!clip) return;
    // Inside the press itself: a browser allows sound only then.
    clip.muted = false;
    clip.play().catch(() => onSound(false));
  };

  return (
    <div
      ref={card}
      className="relative aspect-[9/16] w-[72vw] max-w-[300px] flex-shrink-0 snap-center overflow-hidden rounded-2xl bg-slate-900 ring-1 ring-white/10 sm:w-[240px] md:w-[260px]"
    >
      <video
        ref={video}
        src={near ? reel.src : undefined}
        poster={reel.poster}
        muted
        loop
        playsInline
        preload={near ? 'auto' : 'none'}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        aria-label={reel.caption}
        className="absolute inset-0 h-full w-full object-cover"
      />
      {!sound && (
        <button
          type="button"
          onClick={playWithSound}
          aria-label="Play with sound"
          className="group absolute inset-0 flex items-center justify-center"
        >
          <span
            className={`absolute inset-0 transition-colors ${playing ? 'bg-transparent' : 'bg-slate-900/25'}`}
          />
          <span className="relative flex h-16 w-16 items-center justify-center rounded-full bg-white/95 shadow-xl ring-1 ring-black/5 transition-transform duration-200 group-hover:scale-110 md:h-[72px] md:w-[72px]">
            <Play className="ml-1 h-7 w-7 fill-[#1D2D3D] text-[#1D2D3D] md:h-8 md:w-8" />
          </span>
        </button>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-4">
        <p className="text-sm font-semibold leading-snug text-white">{reel.caption}</p>
      </div>
      {sound && (
        <button
          type="button"
          onClick={() => onSound(false)}
          aria-label="Mute video"
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur transition-colors hover:bg-black/70"
        >
          <Volume2 className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function ReelsSection({ intro }: { intro: string }) {
  const { city, showcase } = useLanding();
  const [loud, setLoud] = useState<string | null>(null);
  const elsewhere = city === 'derby' ? 'Nottingham' : 'Derby';
  const reels = (showcase.workGallery ?? []).flatMap((item): Reel[] => {
    if (item.media !== 'video' || !item.real || !item.url) return [];
    // One gallery feeds both cities' pages, so a caption that names the other city says it without one.
    const caption = item.caption ?? '';
    return [
      {
        src: item.url,
        poster: item.posterUrl,
        caption: caption.includes(elsewhere) ? 'On the job, every day' : caption,
      },
    ];
  });
  if (!reels.length) return null;
  return (
    <section className="bg-slate-900 px-4 lg:px-8 py-16 lg:py-24">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-12 lg:mb-16">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4">
            See the work in motion
          </h2>
          <p className="text-white/60 text-lg">{intro}</p>
        </div>
        <div
          className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 [scrollbar-width:none] sm:flex-wrap sm:justify-center sm:snap-none sm:overflow-visible [&::-webkit-scrollbar]:hidden"
          role="list"
          aria-label="Recent jobs, on video"
        >
          {reels.map((reel) => (
            <div role="listitem" key={reel.src}>
              <ReelCard
                reel={reel}
                sound={loud === reel.src}
                onSound={(on) => setLoud(on ? reel.src : null)}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
