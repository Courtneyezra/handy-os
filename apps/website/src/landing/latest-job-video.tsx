import { useState } from 'react';
import { Play } from 'lucide-react';

const MEDIA = 'n3dh959arn';

function addScript(src: string, module: boolean): void {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const script = document.createElement('script');
  script.src = src;
  script.async = true;
  if (module) script.type = 'module';
  document.body.appendChild(script);
}

/** The team's latest job. Nothing of Wistia's, its player or its cookies, loads before the press. */
export function LatestJobVideo({ poster }: { poster: string }) {
  const [playing, setPlaying] = useState(false);

  const play = (): void => {
    addScript('https://fast.wistia.com/player.js', false);
    addScript(`https://fast.wistia.com/embed/${MEDIA}.js`, true);
    setPlaying(true);
  };

  if (playing)
    return (
      <div
        className="absolute inset-0 flex items-center justify-center bg-slate-900"
        dangerouslySetInnerHTML={{
          __html: `<wistia-player media-id="${MEDIA}" aspect="1" autoplay="true" style="display:block;width:100%"></wistia-player>`,
        }}
      />
    );
  return (
    <button
      type="button"
      onClick={play}
      aria-label="Play video"
      className="group absolute inset-0 h-full w-full overflow-hidden"
    >
      <img
        src={poster}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        className="absolute inset-0 h-full w-full object-cover"
      />
      <span className="absolute inset-0 bg-slate-900/25 transition-colors duration-200 group-hover:bg-slate-900/15" />
      <span className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 shadow-xl ring-1 ring-black/5 transition-transform duration-200 group-hover:scale-110 md:h-20 md:w-20">
        <Play className="ml-1 h-7 w-7 fill-[#1D2D3D] text-[#1D2D3D] md:h-9 md:w-9" />
      </span>
    </button>
  );
}
