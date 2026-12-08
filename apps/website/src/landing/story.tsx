/** The landlord page's problem section: one repair on a lock screen, the usual way and then with the plan. */
import { useEffect, useRef, useState } from 'react';
import type { StoryMessage } from './config';
import { OFFER_TAGS, visitCounter } from './context';
import fitted from './images/story-fitted.webp';
import hand from './images/story-hand.webp';
import tap from './images/story-tap.webp';
import tenant from './images/story-tenant.webp';
import { useOffer } from './offer-sections';
import { createStoryPlayer, type PhoneStyle } from './story-player';

const HEADING = 'text-3xl md:text-4xl lg:text-5xl font-bold';
const IMAGES = { tap, fitted, hand, tenant };
const NARROW = '(max-width: 767.98px)';

/** Apple devices (Macs and iPads too) get the iPhone style and Android phones the Android style. */
function styleFor(userAgent: string): PhoneStyle {
  return /Android/.test(userAgent) ? 'android' : 'ios';
}

function StillMessage({ message }: { message: StoryMessage }) {
  const { people } = useOffer().content.story;
  const to = people[message.to].toName;
  return (
    <li className="rounded-2xl bg-slate-100 px-4 py-3 text-slate-700">
      <span className="block text-xs font-bold text-slate-500">
        {message.day} {message.time} ·{' '}
        {message.from === 'you' ? `${people.you.name}, to ${to}` : people[message.from].name}
      </span>
      {message.text}
    </li>
  );
}

export function OfferStory() {
  const { story } = useOffer().content;
  const stage = useRef<HTMLDivElement>(null);
  // The phone is drawn only where the page can run it and the visitor allows motion; otherwise, and
  // before the script loads, the section shows both acts' messages and the two numbers still.
  const [moving, setMoving] = useState(false);
  const [tapSeen, setTapSeen] = useState(true);

  useEffect(() => {
    setMoving(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, []);

  useEffect(() => {
    const root = stage.current;
    if (!moving || !root) return;
    const narrow = window.matchMedia(NARROW);
    const player = createStoryPlayer({
      root,
      story,
      images: IMAGES,
      style: styleFor(navigator.userAgent),
      layout: narrow.matches ? 'phone' : 'desktop',
      onStart: () => setTapSeen(false),
      onTap: () => setTapSeen(true),
      onFinish: () => visitCounter()?.capture('offer_story_played', OFFER_TAGS),
      onReplay: () => visitCounter()?.capture('offer_story_replay', OFFER_TAGS),
    });
    const onWidth = () => player.setLook({ layout: narrow.matches ? 'phone' : 'desktop' });
    narrow.addEventListener('change', onWidth);
    // It plays once, when it comes into view; the visitor's Replay plays it again.
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        player.play();
      },
      { threshold: 0.4 },
    );
    seen.observe(root);
    return () => {
      seen.disconnect();
      narrow.removeEventListener('change', onWidth);
      player.destroy();
      root.innerHTML = '';
      setTapSeen(true);
    };
  }, [moving, story]);

  return (
    <section id="story" className="bg-white px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16">
      <div className="max-w-5xl mx-auto">
        <div className="text-center max-w-3xl mx-auto mb-10 lg:mb-14">
          <p className="inline-block mb-4 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-amber-800">
            {story.eyebrow}
          </p>
          <h2 className={`${HEADING} text-slate-900 mb-4 text-balance`}>{story.heading}</h2>
          <p className="text-slate-500 text-lg text-balance">{story.lead}</p>
        </div>

        {moving && <div ref={stage} className="hstage" />}

        <div className={moving ? 'sr-only' : 'grid gap-4 md:grid-cols-2 items-start'}>
          <div>
            <h3 className="mb-3 text-lg font-bold text-slate-900">{story.usual.heading}</h3>
            <ol className="space-y-2 text-sm">
              {story.usual.messages.map((message) => (
                <StillMessage key={message.day + message.time} message={message} />
              ))}
            </ol>
          </div>
          <div>
            <h3 className="mb-3 text-lg font-bold text-slate-900">{story.handy.heading}</h3>
            <ol className="space-y-2 text-sm">
              {story.handy.captions.map((line) => (
                <li key={line} className="rounded-2xl bg-amber-100 px-4 py-3 text-amber-900">
                  {line}
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 mt-8 max-w-4xl mx-auto">
          <div className="rounded-3xl bg-slate-100 text-slate-700 p-4 md:p-6">
            <b className="block text-4xl md:text-6xl font-extrabold leading-none mb-2 text-slate-900">
              {story.tiles.messages.figure}
            </b>
            <span className="text-sm md:text-base font-semibold leading-snug">
              {story.tiles.messages.label}
            </span>
          </div>
          <div
            className={`rounded-3xl bg-amber-400 text-slate-900 p-4 md:p-6 transition-opacity duration-500 ${tapSeen ? '' : 'opacity-35'}`}
          >
            <b className="block text-4xl md:text-6xl font-extrabold leading-none mb-2">
              {story.tiles.tap.figure}
            </b>
            <span className="text-sm md:text-base font-semibold leading-snug">{story.tiles.tap.label}</span>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-slate-500 max-w-4xl mx-auto">{story.note}</p>
      </div>
    </section>
  );
}
