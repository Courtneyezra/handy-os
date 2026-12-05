/**
 * The design-system components, written out from the component reference.
 * Props follow `components/index.d.ts` plus what each component's README describes
 * (`Screen layout`, `Card span`). The compiled bundle is not shipped.
 */
import {
  createElement,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Kids = { children?: ReactNode; className?: string; style?: CSSProperties };

export interface ScreenProps extends Kids {
  surface?: 'customer' | 'internal' | 'dark';
  /** `column` centres one column from 600px. `wide` flows cards into columns from 900px. */
  layout?: 'column' | 'wide';
}

export function Screen({
  surface = 'internal',
  layout = 'column',
  className,
  style,
  children,
}: ScreenProps): ReactElement {
  return (
    <div
      className={cx(
        'hs',
        'hs-screen',
        `hs-l-${layout}`,
        surface === 'customer' ? 'hs-cust' : 'hs-int',
        surface === 'dark' && 'hs-dark',
        className,
      )}
      style={style}
    >
      {children}
    </div>
  );
}

export function Body({ className, style, children }: Kids): ReactElement {
  return (
    <div className={cx('hs-body', className)} style={style}>
      {children}
    </div>
  );
}

export interface WordmarkProps {
  onLight?: boolean;
  className?: string;
}

export function Wordmark({ onLight, className }: WordmarkProps): ReactElement {
  return (
    <span
      className={cx('hs-logo', onLight && 'hs-logo-onlight', className)}
      role="img"
      aria-label="Handy Services"
    >
      Handy<i>Services</i>
    </span>
  );
}

export interface TopBarProps extends Kids {
  surface?: 'customer' | 'internal';
  logo?: boolean;
  eyebrow?: ReactNode;
  title?: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
}

export function TopBar({
  surface,
  logo,
  eyebrow,
  title,
  sub,
  right,
  className,
  children,
}: TopBarProps): ReactElement {
  return (
    <div className={cx('hs-top', surface === 'customer' && 'hs-top-cust', className)}>
      <div className="hs-in">
        {logo ? <Wordmark /> : null}
        {eyebrow ? (
          <div className="hs-ey" style={logo ? { marginTop: 12 } : undefined}>
            {eyebrow}
          </div>
        ) : null}
        <div className="hs-row hs-sp" style={{ alignItems: 'flex-end', marginTop: 2 }}>
          {title ? <div className="hs-big hs-grow">{title}</div> : null}
          {right ? <div style={{ flex: 'none' }}>{right}</div> : null}
        </div>
        {sub ? (
          <div
            className="hs-tiny"
            style={surface === 'customer' ? { opacity: 0.8 } : { color: 'var(--slate-400)', marginTop: 2 }}
          >
            {sub}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** hy = customer primary. navy and line = customer secondary. amber = internal primary. dark = a decision on a light card. slate = on dark. ghost = secondary. red = destructive. */
  variant?: 'hy' | 'navy' | 'line' | 'amber' | 'dark' | 'slate' | 'ghost' | 'red';
  size?: 'md' | 'sm' | 'lg';
  /** Grows to fill its row unless false. */
  block?: boolean;
  busy?: boolean;
}

export function Button({
  variant = 'amber',
  size,
  block,
  busy,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps): ReactElement {
  return (
    <button
      type={type}
      {...rest}
      aria-busy={busy ? true : undefined}
      disabled={Boolean(busy) || disabled}
      className={cx(
        'hs-btn',
        `hs-btn-${variant}`,
        size === 'sm' && 'hs-btn-sm',
        size === 'lg' && 'hs-btn-lg',
        block !== false && 'hs-grow',
        className,
      )}
    >
      {children}
    </button>
  );
}

export interface ChipProps extends Kids {
  tone?: 'a' | 'g' | 'r' | 's' | 'd';
}

export function Chip({ tone = 's', className, style, children }: ChipProps): ReactElement {
  return (
    <span className={cx('hs-chip', `hs-chip-${tone}`, className)} style={style}>
      {children}
    </span>
  );
}

export interface CardProps extends Kids {
  tone?: 'plain' | 'total' | 'decision' | 'limit' | 'note' | 'ask' | 'quiet' | 'input';
  as?: keyof JSX.IntrinsicElements;
  /** On a wide screen, the card runs the full width of the grid. */
  span?: boolean;
}

export function Card({
  tone = 'plain',
  as = 'div',
  span,
  className,
  style,
  children,
}: CardProps): ReactElement {
  return createElement(
    as,
    {
      className: cx('hs-card', tone !== 'plain' && `hs-card-${tone}`, span && 'hs-span', className),
      style,
    },
    children,
  );
}

function money(amount: number): string {
  return `£${amount}`;
}

export interface QuotePriceProps {
  amount: number | string;
  eyebrow?: string;
  note?: string;
}

export function QuotePrice({ amount, eyebrow, note }: QuotePriceProps): ReactElement {
  return (
    <div className="hs-price">
      {eyebrow ? (
        <div className="hs-ey" style={{ color: 'var(--amber)' }}>
          {eyebrow}
        </div>
      ) : null}
      <div className="hs-amt" style={{ marginTop: 6 }}>
        {typeof amount === 'number' ? money(amount) : amount}
      </div>
      <div className="hs-tiny" style={{ opacity: 0.8, marginTop: 6 }}>
        {note ?? 'Fixed price. Labour and materials included.'}
      </div>
    </div>
  );
}

export interface SlotPickerProps {
  slots: { day: string; window: string }[];
  value?: number;
  onChange?: (index: number) => void;
  label?: string;
}

export function SlotPicker({ slots, value, onChange, label }: SlotPickerProps): ReactElement {
  return (
    <div className="hs-slots" role="group" aria-label={label ?? 'Pick a time'}>
      {slots.map((slot, index) => (
        <button
          key={`${slot.day}-${slot.window}-${index}`}
          type="button"
          className="hs-slot"
          aria-pressed={value === index}
          onClick={() => onChange?.(index)}
        >
          <b>{slot.day}</b>
          <div className="hs-tiny">{slot.window}</div>
        </button>
      ))}
    </div>
  );
}

export interface AvatarProps {
  initials: string;
  /** His photo, when the business has set one: it stands in for the initials. */
  photoUrl?: string | null;
  size?: number;
  bg?: string;
  color?: string;
}

/** A person's face: their photo when there is one, else their initials. Decorative: the name is beside it. */
export function Avatar({ initials, photoUrl, size = 42, bg, color }: AvatarProps): ReactElement {
  if (photoUrl)
    return (
      <img
        className="hs-av hs-av-photo"
        src={photoUrl}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        style={{ width: size, height: size }}
      />
    );
  return (
    <div
      className="hs-av"
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size < 40 ? 12 : undefined, background: bg, color }}
    >
      {initials}
    </div>
  );
}

/** Up to two initials from a name: "Alex Smith" is "AS", "Sam" is "S". */
export function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase())
    .slice(0, 2)
    .join('');
}

export interface PhotosProps {
  items: ({ src: string; alt: string } | { label: string })[];
  size?: number;
}

export function Photos({ items, size }: PhotosProps): ReactElement {
  const box = size ? { width: size, height: size } : undefined;
  return (
    <div className="hs-thumbs">
      {items.map((item, index) =>
        'src' in item ? (
          <img key={index} src={item.src} alt={item.alt} style={box} />
        ) : (
          <div key={index} className="hs-ph" role="img" aria-label={item.label} style={box}>
            {item.label}
          </div>
        ),
      )}
    </div>
  );
}

function clockWords(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ${rest} ${rest === 1 ? 'second' : 'seconds'} left`;
}

export interface OfferClockProps {
  seconds: number;
  total?: number;
  paused?: boolean;
  className?: string;
}

/** The offer clock. It does not animate: the screen that owns it re-renders each second. */
export function OfferClock({ seconds, total = 1800, paused, className }: OfferClockProps): ReactElement {
  const left = Math.max(0, Math.floor(seconds));
  const circumference = 2 * Math.PI * 34;
  const drawn = Math.round(circumference * (paused ? 1 : left / total));
  const digits = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const mins = Math.floor(left / 60);
  return (
    <div className={cx('hs-clock', className)}>
      <svg
        viewBox="0 0 80 80"
        width={84}
        height={84}
        role="img"
        aria-label={paused ? 'Paused until 8am' : clockWords(left)}
      >
        <circle className="track" cx={40} cy={40} r={34} fill="none" strokeWidth={8} />
        <circle
          className="arc"
          cx={40}
          cy={40}
          r={34}
          fill="none"
          strokeWidth={8}
          strokeLinecap="round"
          strokeDasharray={`${drawn} ${Math.round(circumference)}`}
          transform="rotate(-90 40 40)"
        />
        <text x={40} y={45} textAnchor="middle" fontSize={16} fontWeight={800}>
          {digits}
        </text>
      </svg>
      <div>
        <b style={{ fontSize: 15 }}>
          {paused ? 'Paused until 8am' : `Yours for ${mins} more minute${mins === 1 ? '' : 's'}`}
        </b>
        <div className="hs-tiny hs-mut">
          {paused
            ? 'The offer is still yours. The clock starts at 8am.'
            : 'Then it goes to the next handyman. Saying no costs you nothing.'}
        </div>
      </div>
    </div>
  );
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours ? `${hours}h` : ''}${hours && rest ? ' ' : ''}${rest || !hours ? `${rest}m` : ''}`;
}

export interface TimeStepperProps extends Kids {
  title: ReactNode;
  aiMinutes: number;
  minutes?: number;
  step?: number;
  min?: number;
  max?: number;
  onChange?: (minutes: number) => void;
  onAskBen?: () => void;
}

export function TimeStepper({
  title,
  aiMinutes,
  minutes,
  step = 15,
  min,
  max,
  onChange,
  onAskBen,
  children,
}: TimeStepperProps): ReactElement {
  const value = minutes ?? aiMinutes;
  const low = min ?? aiMinutes - step;
  const high = max ?? aiMinutes + step;
  const positions: number[] = [];
  for (let next = low; next <= high; next += step) positions.push(next);
  const atMax = value >= high;
  const titleText = typeof title === 'string' ? title : 'Time';
  return (
    <Card tone={atMax ? 'limit' : 'plain'}>
      <b>{title}</b>
      <div
        className="hs-stp"
        role="group"
        aria-label={`${titleText}: ${formatMinutes(value)}`}
        style={{ marginTop: 10 }}
      >
        <button
          type="button"
          className="hs-stp-b"
          aria-label="Less time"
          disabled={value <= low}
          onClick={() => onChange?.(value - step)}
        >
          −
        </button>
        <div className="hs-stp-v" aria-live="polite">
          {formatMinutes(value)}
          {value === aiMinutes ? (
            <div className="hs-tiny">AI estimate</div>
          ) : atMax ? (
            <div className="hs-tiny hs-limit">
              {formatMinutes(value - aiMinutes)} more than the AI · the most you can add
            </div>
          ) : (
            <div className="hs-tiny">
              {value > aiMinutes
                ? `${formatMinutes(value - aiMinutes)} more than the AI`
                : `${formatMinutes(aiMinutes - value)} less than the AI`}
            </div>
          )}
        </div>
        <button
          type="button"
          className="hs-stp-b"
          aria-label="More time"
          disabled={atMax}
          onClick={() => onChange?.(value + step)}
        >
          +
        </button>
      </div>
      <div className="hs-dots" aria-hidden="true">
        {positions.map((position) => (
          <i key={position} className={position === value ? 'on' : undefined} />
        ))}
      </div>
      <div className="hs-row hs-sp hs-tiny hs-mut">
        {positions.map((position) => (
          <span key={position}>
            {position === aiMinutes && value !== aiMinutes ? 'AI ' : ''}
            {formatMinutes(position)}
          </span>
        ))}
      </div>
      {atMax && onAskBen ? (
        <Card tone="ask" style={{ marginTop: 10 }}>
          <b>Need longer than {formatMinutes(high)}?</b> Tell Ben why and he decides. The quote waits until he
          does.
          <Button variant="dark" size="sm" block={false} style={{ marginTop: 8 }} onClick={onAskBen}>
            Ask Ben for more time
          </Button>
        </Card>
      ) : null}
      {children}
    </Card>
  );
}

export interface ProgressStepsProps {
  current?: number;
  steps?: string[];
}

export function ProgressSteps({
  current = 0,
  steps = ['On my way', 'Arrived', 'Complete'],
}: ProgressStepsProps): ReactElement {
  return (
    <div className="hs-steps3">
      {steps.map((step, index) => (
        <div
          key={step}
          className={index < current ? 'done' : index === current ? 'now' : undefined}
          aria-current={index === current ? 'step' : undefined}
        >
          {step}
        </div>
      ))}
    </div>
  );
}

export interface CheckItemProps extends Kids {
  done?: boolean;
  title?: ReactNode;
  note?: ReactNode;
}

export function CheckItem({ done, title, note, style, children }: CheckItemProps): ReactElement {
  return (
    <div className="hs-ck" style={style}>
      <i role="img" aria-label={done ? 'Done' : 'Not done'} className={done ? 'y' : undefined} />
      <div>
        {title ? <b>{title}</b> : null}
        {children}
        {note ? <div className="hs-tiny hs-mut">{note}</div> : null}
      </div>
    </div>
  );
}

export interface TimelineProps {
  items: {
    time: string;
    title: string;
    /** Absent on a stop nothing records pay for. */
    pay?: string;
    meta?: string;
    chip?: { tone: ChipProps['tone']; text: string };
    open?: boolean;
  }[];
  legs?: string[];
}

export function Timeline({ items, legs }: TimelineProps): ReactElement {
  return (
    <div className="hs-tl">
      {items.map((item, index) => (
        <TimelineRow key={`${item.time}-${item.title}`} item={item} leg={legs?.[index]} index={index} />
      ))}
    </div>
  );
}

function TimelineRow({
  item,
  leg,
  index,
}: {
  item: TimelineProps['items'][number];
  leg: string | undefined;
  index: number;
}): ReactElement {
  return (
    <>
      <div className="t">{item.time}</div>
      <Card tone={item.open ? 'decision' : 'plain'}>
        <div className="hs-row hs-sp">
          <b>{item.title}</b>
          {item.pay ? <b>{item.pay}</b> : null}
        </div>
        {item.meta ? <div className="hs-tiny hs-mut">{item.meta}</div> : null}
        {item.chip ? (
          <Chip tone={item.chip.tone} style={{ marginTop: 6 }}>
            {item.chip.text}
          </Chip>
        ) : null}
      </Card>
      {leg ? (
        <div className="leg" key={`leg-${index}`}>
          {leg}
        </div>
      ) : null}
    </>
  );
}

export interface MeterProps {
  value: number;
  max: number;
  label: string;
  style?: CSSProperties;
}

export function Meter({ value, max, label, style }: MeterProps): ReactElement {
  const ceiling = max || 1;
  const pct = Math.max(0, Math.min(100, (value / ceiling) * 100));
  return (
    <div
      className="hs-meter"
      role="meter"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-label={label}
      style={style}
    >
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

export interface MessageProps {
  from?: 'me' | 'them' | 'ai' | 'held';
  meta?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function Message({ from = 'them', meta, footer, children, className }: MessageProps): ReactElement {
  return (
    <div className={cx('hs-msg', `hs-msg-${from}`, className)}>
      {children}
      {meta ? <small>{meta}</small> : null}
      {footer}
    </div>
  );
}

export interface ExceptionCardProps {
  kind: 'complaint' | 'unassigned' | 'range' | 'quality';
  rank: number;
  waited: string;
  title: ReactNode;
  detail?: ReactNode;
  label?: string;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}

const EXCEPTION_KIND = {
  complaint: { edge: 'r', tone: 'r', label: 'Complaint' },
  unassigned: { edge: 'a', tone: 'a', label: 'Unassigned' },
  range: { edge: 'a', tone: 'a', label: 'Quote out of range' },
  quality: { edge: 's', tone: 's', label: 'Quality check' },
} as const;

export function ExceptionCard({
  kind,
  rank,
  waited,
  title,
  detail,
  label,
  actions,
  children,
  className,
}: ExceptionCardProps): ReactElement {
  const known = EXCEPTION_KIND[kind];
  return (
    <div className={cx('hs-card', 'hs-ex', `hs-ex-${known.edge}`, className)}>
      <div className="hs-row hs-sp">
        <div className="hs-row" style={{ gap: 8 }}>
          <div className="hs-rank" aria-label={`Rank ${rank}`}>
            {rank}
          </div>
          <Chip tone={known.tone}>{label ?? known.label}</Chip>
        </div>
        <span className="hs-tiny hs-mut">{waited}</span>
      </div>
      <b style={{ display: 'block', marginTop: 8 }}>{title}</b>
      {detail ? <div className="hs-tiny hs-mut">{detail}</div> : null}
      {children}
      {actions ? (
        <div className="hs-row" style={{ marginTop: 10 }}>
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export interface KpiProps {
  label: string;
  value: ReactNode;
  note?: string;
  hot?: boolean;
}

export function Kpi({ label, value, note, hot }: KpiProps): ReactElement {
  return (
    <div className={cx('hs-kpi', hot && 'hs-kpi-hot')}>
      <div className={cx('hs-tiny', !hot && 'hs-mut')}>{label}</div>
      <div className="v">{value}</div>
      {note ? <div className={cx('hs-tiny', hot ? 'hs-note' : 'hs-mut')}>{note}</div> : null}
    </div>
  );
}

export interface FunnelProps {
  rows: { label: string; value: number }[];
}

export function Funnel({ rows }: FunnelProps): ReactElement {
  const top = rows[0]?.value ?? 1;
  return (
    <div className="hs-fun">
      {rows.map((row, index) => (
        <div key={index} className="r">
          <span>{row.label}</span>
          <div className="bar" style={{ width: `${Math.round((row.value / (top || 1)) * 100)}%` }} />
          <b>{row.value}</b>
        </div>
      ))}
    </div>
  );
}

export interface KeyValueProps {
  rows: [ReactNode, ReactNode][];
  style?: CSSProperties;
}

export function KeyValue({ rows, style }: KeyValueProps): ReactElement {
  return (
    <div className="hs-kv" style={style}>
      {rows.map(([key, value], index) => (
        <KeyValueRow key={index} label={key} value={value} />
      ))}
    </div>
  );
}

function KeyValueRow({ label, value }: { label: ReactNode; value: ReactNode }): ReactElement {
  return (
    <>
      <span>{label}</span>
      <b>{value}</b>
    </>
  );
}

export interface TabBarProps {
  tabs: string[];
  current?: number;
  onChange?: (index: number) => void;
  label?: string;
}

export function TabBar({ tabs, current, onChange, label }: TabBarProps): ReactElement {
  return (
    <nav className="hs-tabbar" aria-label={label ?? 'Sections'}>
      <div className="hs-in">
        {tabs.map((tab, index) => (
          <button
            key={tab}
            type="button"
            className="hs-tab"
            aria-current={current === index ? 'page' : undefined}
            onClick={() => onChange?.(index)}
          >
            {tab}
          </button>
        ))}
      </div>
    </nav>
  );
}

export interface CoverProps {
  title?: string;
  tag?: string;
  className?: string;
}

/** The title plate from the design system. The drawing is decorative; the words are the name. */
export function Cover({
  title = 'Handy OS',
  tag = 'Slate and amber for the van and the desk; navy and amber for the customer.',
  className,
}: CoverProps): ReactElement {
  return (
    <div className={cx('hs-cover', className)}>
      <svg viewBox="0 0 960 288" aria-hidden="true">
        <rect fill="var(--navy)" x="480" y="-16" width="160" height="320" rx="22" />
        <rect className="amber" fill="var(--amber)" x="656" y="-16" width="320" height="136" rx="22" />
        <rect className="ink" fill="var(--slate-900)" x="656" y="136" width="216" height="168" rx="22" />
        <rect className="amb4" fill="var(--amber-400)" x="888" y="136" width="88" height="168" rx="22" />
        <rect fill="var(--slate-700)" x="680" y="160" width="44" height="44" rx="22" />
        <rect fill="var(--slate-700)" x="740" y="160" width="44" height="44" rx="22" />
        <rect fill="var(--amber-400)" x="800" y="160" width="44" height="44" rx="22" />
        <rect fill="var(--slate-700)" x="680" y="220" width="104" height="44" rx="22" />
        <rect fill="var(--slate-700)" x="800" y="220" width="44" height="44" rx="22" />
      </svg>
      <div className="hs-cover-text">
        <p className="hs-cover-name">{title}</p>
        <p className="hs-tiny hs-mut">{tag}</p>
      </div>
    </div>
  );
}

export interface NoticeLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  /** Where the notice is served. */
  href: string;
}

/**
 * The link a page's small print carries to a notice the customer may read first (the privacy
 * notice). Always underlined, so it reads as a link wherever a page's own styles put it.
 */
export function NoticeLink({ href, className, children, ...rest }: NoticeLinkProps): ReactElement {
  return (
    <a {...rest} href={href} className={cx('hs-notice-link', className)}>
      {children}
    </a>
  );
}
