import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { MapPin, Star, Truck } from 'lucide-react';
import type { City } from './config';
import { useLanding } from './context';
import { GUARANTEE_MONTHS } from './guarantee';
import derbyMap from './images/map-derby.webp';
import nottinghamMap from './images/map-nottingham.webp';
import { AxaLogo } from './parts';

/** A van on the map: how far across and down it stands, in percent, and what its pop-up says. */
interface Van {
  x: number;
  y: number;
  place: string;
  work: string;
  /** Out of five; all five unless it says. */
  stars?: number;
}

const VANS: Record<City, Van[]> = {
  derby: [
    { x: 50, y: 45, place: 'Derby City', work: 'Plumbing Repair' },
    { x: 25, y: 30, place: 'Littleover', work: 'Joinery' },
    { x: 75, y: 35, place: 'Chaddesden', work: 'Painting', stars: 4 },
    { x: 15, y: 25, place: 'Mickleover', work: 'Electrical' },
    { x: 80, y: 60, place: 'Alvaston', work: 'Gardening' },
    { x: 85, y: 45, place: 'Spondon', work: 'TV Mounting' },
    { x: 35, y: 20, place: 'Allestree', work: 'Bathroom Fix' },
    { x: 90, y: 55, place: 'Oakwood', work: 'Shelf Installation' },
  ],
  nottingham: [
    { x: 50, y: 50, place: 'Nottingham', work: 'Furniture Assembly' },
    { x: 30, y: 70, place: 'Beeston', work: 'Door Repair' },
    { x: 65, y: 25, place: 'Arnold', work: 'Plumbing Repair' },
    { x: 55, y: 75, place: 'West Bridgford', work: 'Electrical' },
    { x: 75, y: 50, place: 'Carlton', work: 'Painting', stars: 4 },
    { x: 40, y: 35, place: 'Sherwood', work: 'TV Mounting' },
  ],
};

const MAPS: Record<City, string> = { derby: derbyMap, nottingham: nottinghamMap };
const BLOB = '30% 70% 70% 30% / 30% 30% 70% 70%';
const SCREEN_MARGIN_PX = 12;

function VanPopup({ van }: { van: Van }) {
  const card = useRef<HTMLDivElement>(null);
  // The map's tilt carries a pop-up near its edge past the side of a phone, so it is measured and
  // moved back on. The arrow stays on the van.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const centre = (box.left + box.right) / 2;
    const half = el.offsetWidth / 2;
    const right = window.innerWidth - SCREEN_MARGIN_PX;
    const shift = Math.min(0, right - (centre + half)) + Math.max(0, SCREEN_MARGIN_PX - (centre - half));
    if (shift) el.style.transform = `translateX(${Math.round(shift)}px)`;
  }, []);
  return (
    <m.div
      initial={{ opacity: 0, x: '-50%', y: 10, scale: 0.8 }}
      animate={{ opacity: 1, x: '-50%', y: 0, scale: 1 }}
      exit={{ opacity: 0, x: '-50%', y: -10, scale: 0.8 }}
      transition={{ duration: 0.3 }}
      className="absolute left-1/2 top-full mt-2 z-30"
    >
      <div
        ref={card}
        className="bg-white/95 backdrop-blur-md border border-slate-200 p-3 rounded-xl shadow-xl w-48 text-left"
      >
        <div className="flex items-center gap-1 mb-1">
          {[1, 2, 3, 4, 5].map((star) => (
            <Star
              key={star}
              className={`w-3 h-3 ${star <= (van.stars ?? 5) ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`}
            />
          ))}
        </div>
        <div className="font-bold text-slate-900 text-sm">{van.work}</div>
        <div className="flex items-center gap-1 text-xs text-slate-500 mt-1">
          <MapPin className="w-3 h-3" />
          {van.place}
        </div>
      </div>
      <div className="absolute left-1/2 -translate-x-1/2 -top-1 w-2 h-2 bg-white border-l border-t border-slate-200 rotate-45" />
    </m.div>
  );
}

function AnimatedMap() {
  const { city, cityName } = useLanding();
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const vans = VANS[city];
    let close: ReturnType<typeof setTimeout> | undefined;
    const show = (): void => {
      setActive(vans[Math.floor(Math.random() * vans.length)]?.place ?? null);
      close = setTimeout(() => setActive(null), 4000);
    };
    const first = setTimeout(show, 1000);
    const next = setInterval(show, 5000);
    return () => {
      clearTimeout(first);
      clearTimeout(close);
      clearInterval(next);
    };
  }, [city]);

  return (
    <div
      className="relative w-full aspect-square md:aspect-[4/3] max-w-3xl mx-auto"
      style={{ perspective: '1000px' }}
    >
      <div
        className="relative w-full h-full transition-transform duration-700 ease-out"
        style={{
          transform: 'rotateX(20deg) rotateY(-10deg) rotateZ(5deg)',
          transformStyle: 'preserve-3d',
        }}
      >
        <div
          className="w-full h-full overflow-hidden bg-slate-100 relative z-0"
          style={{
            borderRadius: BLOB,
            isolation: 'isolate',
            boxShadow: '20px 20px 60px -10px rgba(0,0,0,0.5), inset -10px -10px 40px -10px rgba(0,0,0,0.2)',
          }}
        >
          <img
            src={MAPS[city]}
            alt={`Map of ${cityName}`}
            className="absolute inset-0 w-full h-full object-cover opacity-90"
          />
        </div>

        {/* Outside the clipped map, so a pop-up can hang over its edge. */}
        <div
          className="absolute inset-0 z-10 w-full h-full pointer-events-none"
          style={{ transform: 'translateZ(20px)' }}
        >
          {VANS[city].map((van) => (
            <div
              key={van.place}
              className="absolute"
              style={{
                left: `${van.x}%`,
                top: `${van.y}%`,
                transform: 'translate(-50%, -50%)',
                zIndex: active === van.place ? 20 : 10,
              }}
            >
              <div
                className={`bg-amber-500 text-white p-1.5 rounded-lg shadow-lg transition-all duration-300 ${active === van.place ? 'animate-bounce scale-110' : 'opacity-70'}`}
                style={{ animationDuration: '2s' }}
              >
                <Truck className="w-5 h-5" />
              </div>
              <AnimatePresence>{active === van.place && <VanPopup van={van} />}</AnimatePresence>
            </div>
          ))}
        </div>

        <div
          className="absolute inset-0 border-4 border-amber-400/20 pointer-events-none z-20"
          style={{ borderRadius: BLOB, transform: 'translateZ(-10px) scale(1.05)' }}
        />
      </div>
    </div>
  );
}

function Stat({ figure, label }: { figure: string; label: string }) {
  return (
    <div>
      <p className="text-4xl font-bold text-white mb-1">{figure}</p>
      <p className="text-slate-500 text-sm uppercase tracking-wider">{label}</p>
    </div>
  );
}

export function LocalTrustSection() {
  const { cityName, showcase } = useLanding();
  return (
    <section className="px-4 lg:px-8 pb-16 lg:pb-24 pt-0 -mt-1 overflow-hidden relative">
      <div className="absolute top-0 right-0 w-1/2 h-full bg-blue-500/5 blur-[120px] rounded-full pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-1/2 h-full bg-amber-500/5 blur-[120px] rounded-full pointer-events-none" />

      <div className="max-w-7xl mx-auto grid lg:grid-cols-2 gap-12 items-center relative z-10">
        <div className="hidden lg:block relative p-4">
          <AnimatedMap />
        </div>

        <div className="flex flex-col text-center lg:text-right">
          <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-6 leading-tight">
            {cityName}'s Hardest Working <span className="text-amber-400">Handy Team</span>
          </h2>

          <div className="lg:hidden mb-8 relative p-4">
            <AnimatedMap />
          </div>

          <p className="text-slate-400 text-lg mb-8 max-w-lg mx-auto lg:ml-auto lg:mr-0">
            We're active across {cityName} & the surrounding areas every single day. From neighborhoods to
            city center, our team is busy helping neighbors just like you.
          </p>

          <div className="grid grid-cols-2 gap-6">
            {showcase.reviews && (
              <Stat
                figure={showcase.reviews.rating.toFixed(1)}
                label={`${showcase.reviews.count} Google ${showcase.reviews.count === 1 ? 'review' : 'reviews'}`}
              />
            )}
            <Stat figure="300+" label="Homeowners Served" />
            <div>
              <p className="text-4xl font-bold text-white mb-1">£2M</p>
              <div className="flex items-center justify-center gap-1.5">
                <p className="text-slate-500 text-sm uppercase tracking-wider">Insured</p>
                <AxaLogo className="h-4 w-4 rounded-[2px]" />
              </div>
            </div>
            <Stat figure={`${GUARANTEE_MONTHS}-month`} label="Guarantee" />
          </div>
        </div>
      </div>
    </section>
  );
}
