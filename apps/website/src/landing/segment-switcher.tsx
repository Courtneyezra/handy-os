import { Building2, Home, Store } from 'lucide-react';

const SEGMENTS = [
  { id: 'home', label: 'My Home', shortLabel: 'My Home', Icon: Home },
  { id: 'rentals', label: 'Rental Properties', shortLabel: 'Rentals', Icon: Building2 },
  { id: 'business', label: 'My Business', shortLabel: 'Business', Icon: Store },
] as const;

export type Segment = (typeof SEGMENTS)[number]['id'];

export function SegmentSwitcher({
  active,
  onChange,
}: {
  active: Segment;
  onChange: (segment: Segment) => void;
}) {
  return (
    <div className="w-full flex flex-col items-center justify-center py-6 md:py-8 relative z-20 -mt-6 md:-mt-8 mb-6 md:mb-8 px-4">
      <span className="text-slate-200 text-xs md:text-sm font-medium mb-3 tracking-wide uppercase opacity-80 shadow-sm">
        I need help with...
      </span>
      <div className="relative w-full max-w-full flex justify-center">
        <div className="inline-flex bg-slate-800/80 backdrop-blur-md p-1.5 rounded-full border border-slate-700/50 shadow-xl overflow-x-auto max-w-full overscroll-x-contain touch-pan-x snap-x snap-mandatory">
          {SEGMENTS.map(({ id, label, shortLabel, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={active === id}
              onClick={() => onChange(id)}
              className={`snap-center flex items-center gap-1.5 md:gap-2 px-4 md:px-5 py-2.5 rounded-full text-sm font-medium transition-all duration-300 whitespace-nowrap flex-shrink-0 ${
                active === id
                  ? 'bg-amber-400 text-slate-900 shadow-lg scale-100 md:scale-105'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <Icon className={`w-4 h-4 ${active === id ? 'text-slate-900' : 'text-slate-400'}`} />
              <span className="hidden md:inline">{label}</span>
              <span className="md:hidden">{shortLabel}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
