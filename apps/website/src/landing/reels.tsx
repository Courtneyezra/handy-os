import { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';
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
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(motion.matches);
    update();
    motion.addEventListener('change', update);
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
      motion.removeEventListener('change', update);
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
    if (reduced) return;
    const play = (): void => {
      clip.play().catch(() => {
        // The browser refused to start it by itself: the play button is there for that.
      });
    };
    if (clip.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) play();
    else clip.addEventListener('canplay', play, { once: true });
    return () => clip.removeEventListener('canplay', play);
  }, [near, onScreen, sound, reduced]);

  const toggleSound = (): void => {
    const clip = video.current;
    if (!clip) return;
    // Unmute inside the press, while the browser still grants permission to play audio.
    clip.muted = sound;
    onSound(!sound);
    if (!sound && !reduced && clip.paused) clip.play().catch(() => onSound(false));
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
      {(reduced || !playing) && (
        <button
          type="button"
          onClick={() => {
            if (playing) video.current?.pause();
            else video.current?.play().catch(() => setPlaying(false));
          }}
          aria-label={`${playing ? 'Pause' : 'Play'} video: ${reel.caption}`}
          className="absolute inset-0 flex items-center justify-center"
        >
          {!playing && (
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow-lg">
              <Play size={24} strokeWidth={2.4} className="ml-0.5" aria-hidden="true" />
            </span>
          )}
        </button>
      )}
      <p className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-3 pt-10 pb-3 pr-14 text-left text-[13.5px] font-semibold leading-snug text-white">
        {reel.caption}
      </p>
      <button
        type="button"
        onClick={toggleSound}
        aria-label={`${sound ? 'Mute' : 'Turn on sound for'} ${reel.caption}`}
        aria-pressed={sound}
        className="absolute right-2.5 bottom-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/70 text-white backdrop-blur-sm"
      >
        {sound ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
      </button>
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
    const caption = item.caption
      ?.replace(new RegExp(`(?:\\s+(?:in|near)|\\s*[,·–-])?\\s*\\b${elsewhere}\\b(?:\\s*[:·–-])?`, 'i'), '')
      .trim();
    return [
      {
        src: item.url,
        poster: item.posterUrl,
        caption: caption || 'On the job',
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
