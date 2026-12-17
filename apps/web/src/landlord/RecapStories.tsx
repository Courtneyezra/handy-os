import type { LandlordRecapView } from '@handy-os/contracts';
import { useMemo, useRef, useState } from 'react';
import './recap.css';

type Home = LandlordRecapView['homes'][number];
type Story = { label: string; value: string; detail: string };

const amount = (pence: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);
const hasActivity = (home: Home) =>
  home.repairs !== 0 || home.sorted !== 0 || home.visits !== 0 || home.spentPence !== 0;

function stories(home: Home): Story[] {
  const cards: Story[] = [{ label: 'Your year', value: 'With Handy', detail: home.address }];
  if (home.repairs)
    cards.push({
      label: 'Repairs',
      value: String(home.repairs),
      detail: home.repairs === 1 ? 'repair completed' : 'repairs completed',
    });
  if (home.sorted)
    cards.push({
      label: 'Sorted',
      value: String(home.sorted),
      detail: home.sorted === 1 ? 'issue sorted without a call-out' : 'issues sorted without a call-out',
    });
  if (home.visits)
    cards.push({
      label: 'Home visits',
      value: String(home.visits),
      detail: home.visits === 1 ? 'visit completed' : 'visits completed',
    });
  if (home.spentPence)
    cards.push({
      label: 'Repairs',
      value: amount(home.spentPence),
      detail: 'net paid for repairs, including refunds',
    });
  return cards;
}

function saveStory(story: Story, period: string, home: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('the picture could not be created');
  ctx.fillStyle = '#1b2a4a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#f5a623';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText(story.label.toUpperCase(), 80, 120, 920);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 96px sans-serif';
  ctx.fillText(story.value, 80, 460, 920);
  ctx.font = '40px sans-serif';
  ctx.fillText(story.detail, 80, 550, 920);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '36px sans-serif';
  let line = '';
  let y = 760;
  for (const word of home.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > 920) {
      ctx.fillText(line, 80, y);
      y += 50;
      line = word;
    } else line = next;
  }
  if (line) ctx.fillText(line, 80, y);
  ctx.font = '32px sans-serif';
  ctx.fillText(period, 80, 1240, 920);
  const link = document.createElement('a');
  link.download = 'handy-home-recap.png';
  link.href = canvas.toDataURL('image/png');
  link.click();
}

export function RecapStories({ view }: { view: LandlordRecapView }) {
  const homes = useMemo(() => view.homes.filter(hasActivity), [view.homes]);
  const [selected, setSelected] = useState(0);
  const [position, setPosition] = useState(0);
  const [saveError, setSaveError] = useState(false);
  const touchStart = useRef<number | null>(null);
  if (!homes.length) return null;
  const portfolio: Home = {
    propertyId: homes[0]!.propertyId,
    address: 'All your homes',
    repairs: homes.reduce((sum, home) => sum + home.repairs, 0),
    sorted: homes.reduce((sum, home) => sum + home.sorted, 0),
    visits: homes.reduce((sum, home) => sum + home.visits, 0),
    spentPence: homes.reduce((sum, home) => sum + home.spentPence, 0),
  };
  const options = view.homes.length > 1 ? [portfolio, ...homes] : homes;
  const home = options[selected] ?? options[0]!;
  const cards = stories(home);
  const current = cards[Math.min(position, cards.length - 1)]!;
  const day = (value: string) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
  const period = `From ${day(view.from)} to before ${day(view.until)}`;
  return (
    <section className="hs-recap" aria-label="Your year in review">
      <h2>Your year in review</h2>
      {options.length > 1 && (
        <label>
          Choose a home{' '}
          <select
            value={selected}
            onChange={(event) => {
              setSelected(Number(event.currentTarget.value));
              setPosition(0);
            }}
          >
            {options.map((home, index) => (
              <option key={`${home.propertyId}-${index}`} value={index}>
                {home.address}
              </option>
            ))}
          </select>
        </label>
      )}
      <div
        className="hs-recap-card"
        aria-live="polite"
        onTouchStart={(event) => {
          touchStart.current = event.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(event) => {
          const end = event.changedTouches[0]?.clientX;
          if (touchStart.current !== null && end !== undefined && Math.abs(touchStart.current - end) >= 50) {
            const direction = end < touchStart.current ? 1 : -1;
            setPosition((previous) => Math.max(0, Math.min(cards.length - 1, previous + direction)));
          }
          touchStart.current = null;
        }}
      >
        <div
          className="hs-recap-progress"
          role="progressbar"
          aria-label="Story card"
          aria-valuemin={1}
          aria-valuemax={cards.length}
          aria-valuenow={Math.min(position, cards.length - 1) + 1}
        >
          {cards.map((card, index) => (
            <span key={card.label + card.value} data-active={index <= position} />
          ))}
        </div>
        <p className="hs-recap-label">{current.label}</p>
        {current.label !== 'Your year' && <p className="hs-recap-home">{home.address}</p>}
        <p className="hs-recap-value">{current.value}</p>
        <p>{current.detail}</p>
        <p className="hs-recap-period">
          {period}
          <br />
          Swipe or use the buttons to see your year.
        </p>
      </div>
      <div className="hs-recap-actions">
        <button type="button" onClick={() => setPosition(position - 1)} disabled={position === 0}>
          Previous
        </button>
        <button
          type="button"
          onClick={() => setPosition(position + 1)}
          disabled={position >= cards.length - 1}
        >
          Next
        </button>
        <button
          type="button"
          onClick={() => {
            try {
              saveStory(current, period, home.address);
              setSaveError(false);
            } catch {
              setSaveError(true);
            }
          }}
        >
          Save this card
        </button>
      </div>
      {saveError && <p role="alert">We could not save the picture. Please try another browser.</p>}
    </section>
  );
}
