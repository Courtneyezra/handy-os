import type { ReactNode } from 'react';
import { ArrowRight, Star } from 'lucide-react';
import { type Showcase, useLanding } from './context';
import handLogo from './images/hand-logo.webp';

const PRESSABLE =
  'items-center justify-center gap-2 whitespace-nowrap ring-offset-background duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 disabled:active:scale-100 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0';

/** The classes every button on these pages starts from; a button adds its own size and colours. */
export const BUTTON = `${PRESSABLE} inline-flex h-10 transition-[transform,background-color,border-color,color] active:scale-[0.97]`;
export const HERO_BUTTON = `${PRESSABLE} flex h-10 px-4 text-sm transition-transform active:scale-[0.97] hover:scale-105`;
export const SUBMIT_BUTTON = `${PRESSABLE} inline-flex h-14 px-4 py-2 transition-all hover:scale-[1.02] active:scale-95`;

/** A button that takes the visitor back up to the hero, where the form and the contact buttons are. */
export function QuoteLink({ className, children }: { className: string; children: ReactNode }) {
  return (
    <a href="#hero">
      <span className={`${BUTTON} font-bold rounded-full text-lg ${className}`}>
        {children}
        <ArrowRight className="ml-2" />
      </span>
    </a>
  );
}

export function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}

export function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z" />
    </svg>
  );
}

/** AXA underwrites the public liability policy; the mark says only that. */
export function AxaLogo({
  className,
  title = 'Underwritten by AXA',
}: {
  className?: string;
  title?: string;
}) {
  return (
    <svg viewBox="0 0 283.46698 283.46699" className={className} role="img" aria-label={title}>
      <title>{title}</title>
      <rect x="0.0025" y="0.0025" width="283.46448" height="283.46449" fill="#00008f" />
      <polygon points="175.659 139.99 283.467 0 267.544 0 159.38 139.99 175.659 139.99" fill="#ff1721" />
      <path
        fill="#fff"
        d="M216.597,202.461c4.941,13.823,15.122,49.795,19.1695,52.661H209.038a44.57134,44.57134,0,0,0-1.2545-9.4335c-1.1525-4.1115-10.8205-35.215-10.8205-35.215H154.507l-6.675,9.463s8.0175,25.0975,8.5155,26.328c.8645,2.217,4.6925,8.8575,4.6925,8.8575H135.425s-.664-3.833-.913-5.4295c-.2005-1.289-2.427-8.3495-2.427-8.3495s-5.8055,6.362-7.3875,9.3115c-1.597,2.944-2.305,4.4675-2.305,4.4675h-20.039s-.669-3.833-.918-5.4295c-.195-1.289-2.64652-8.916-2.64652-8.916s-5.61,6.8115-7.207,9.7555c-1.587,2.9495-2.2705,4.59-2.2705,4.59h-19.819s5.6005-5.332,7.5585-7.622c3.3005-3.882,15.6005-19.956,15.6005-19.956L87.72,210.47349H45.586s-24.0235,31.5675-24.97049,32.544c-.957.962-7.959,11.011-8.11551,12.1045H0v-7.949a5.9865,5.9865,0,0,1,.493-.4785c.386-.2835,18.213-22.4125,34.59-44.2335,14.717-19.0285,28.5255-37.5345,29.7365-39.297,2.9345-4.2625,7.163-13.4665,7.163-13.4665h21.782s.674,8.4665,1.309,10.522c.566,1.8165,13.8375,45.3615,14.15,45.8305l7.339-9.385-12.544-38.6135s-2.9395-7.2655-3.8965-8.354h25.4445a22.1658,22.1658,0,0,0,.83,6.9185c1.035,3.184,6.4895,22.8665,6.4895,22.8665s17.3535-21.753,18.369-23.3155a14.1,14.1,0,0,0,2.1435-6.4695h21.201s-3.8815,2.8365-10.6835,11.44c-2.285,2.8955-24.673,31.348-24.673,31.348s1.9535,6.66,2.9055,9.97552c.259.952.4395,1.5965.4395,1.665,0,.02948.493-.576,1.34252-1.665,5.77648-7.3195,32.051-41.7725,33.643-44.722,1.284-2.3825,3.1735-5.0925,4.282-8.0415H202.539s.4785,6.1765,1.1085,7.8855Zm-31.475-32.6125c-3.037,6.5335-20.913,28.296-20.913,28.296h28.3105s-5.488-16.8995-6.445-20.708a30.23266,30.23266,0,0,1-.557-7.4025C185.51748,169.6875,185.454,169.126,185.122,169.8485Zm-108.7745,0c-3.037,6.5335-20.913,28.296-20.913,28.296H83.745s-5.483-16.8995-6.44-20.708a30.23266,30.23266,0,0,1-.557-7.4025C76.748,169.6875,76.68,169.126,76.34749,169.8485ZM118.97,235.835l7.793-10.703c-.718-.77152-5.10748-14.082-5.10748-14.082l-7.53452,9.775Z"
      />
    </svg>
  );
}

export function HandLogo({ className }: { className: string }) {
  const { brandName } = useLanding();
  return <img src={handLogo} alt={brandName} className={`${className} object-contain`} />;
}

export function Stars({
  filled = 5,
  className,
  empty = '',
}: {
  filled?: number;
  className: string;
  empty?: string;
}) {
  return (
    <>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} className={star <= filled ? className : empty} />
      ))}
    </>
  );
}

/** The Google rating with what follows it, or only what follows it while the rating is not known. */
export function rated(rating: number | undefined, rest: string): string {
  return rating === undefined ? rest : `${rating.toFixed(1)} · ${rest}`;
}

export function reviewSummary(reviews: NonNullable<Showcase['reviews']>): string {
  return `${reviews.rating.toFixed(1)} · ${reviews.count} Google ${reviews.count === 1 ? 'review' : 'reviews'}`;
}
