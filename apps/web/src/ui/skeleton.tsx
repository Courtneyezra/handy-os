/**
 * The handyman app's loading state: one set of placeholder pieces, laid out per screen. The top bar
 * and the tabs are already real; only the content waits. A load that answers quickly shows nothing
 * at all, so a fast connection never sees a flash of grey. There is no spinner anywhere: the blocks
 * sweep slowly (`.hs-skel` in the design system), and hold still for whoever asked for less motion.
 */
import { useEffect, useState, type CSSProperties, type ReactNode, type Ref } from 'react';

/** A load shorter than this shows no skeleton. */
export const SKELETON_AFTER_MS = 200;

/** True once this much time has passed since the component appeared. */
export function useAfter(ms: number = SKELETON_AFTER_MS): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return late;
}

/**
 * The frame of a skeleton. Screen readers are told at once, by name, that something is loading; the
 * blocks themselves only appear if the wait goes on.
 */
export function Skeleton({
  label,
  as: Tag = 'div',
  className = 'hs-skeleton',
  style,
  frame,
  children,
}: {
  label: string;
  as?: 'div' | 'section';
  className?: string;
  style?: CSSProperties;
  frame?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const late = useAfter();
  return (
    <Tag ref={frame} role="status" aria-busy="true" aria-label={label} className={className} style={style}>
      {late ? children : null}
    </Tag>
  );
}

/** One placeholder block. With no width it fills its row. */
export function Bar({
  w,
  h = 16,
  r,
  mt,
  fill = false,
}: {
  w?: number | string;
  h?: number | string;
  /** The corner radius, when it is not the usual one. */
  r?: number;
  mt?: number;
  /** Fill the space it is given, square-cornered: a photo or a video still to come. */
  fill?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={fill ? 'hs-skel hs-skel-fill' : 'hs-skel'}
      style={fill ? undefined : { width: w, height: h, borderRadius: r, marginTop: mt }}
    />
  );
}

/** A row of a list: a square or round thumb and two lines. */
export function RowBars({ round = false }: { round?: boolean }) {
  return (
    <span className="hs-skel-row" aria-hidden="true">
      <Bar w={48} h={48} r={round ? 999 : 12} />
      <span>
        <Bar w="55%" h={16} />
        <Bar w="85%" h={13} />
      </span>
    </span>
  );
}

const rows = (count: number, round = false) =>
  Array.from({ length: count }, (_, index) => <RowBars key={index} round={round} />);

/** Work: the week strip, the three tabs, and the first list. */
export function WorkSkeleton() {
  return (
    <Skeleton label="Loading your work">
      <Bar h={78} r={18} />
      <Bar h={52} r={16} />
      <Bar w="35%" h={14} mt={6} />
      {rows(3)}
    </Skeleton>
  );
}

/** Today: the title, the day's bar, and the timeline's stops. */
export function DaySkeleton() {
  return (
    <Skeleton label="The route is being arranged">
      <Bar w="40%" h={30} />
      <Bar w="75%" h={13} />
      <Bar h={64} r={16} />
      <Bar w="30%" h={14} mt={6} />
      {rows(3)}
    </Skeleton>
  );
}

/** Messages: the conversations, under the real title. */
export function InboxSkeleton() {
  return <Skeleton label="Loading your messages">{rows(5, true)}</Skeleton>;
}

/** Me: the diary's fortnight, in the diary's own panel. */
export function DiarySkeleton() {
  return (
    <Skeleton label="Loading your diary" as="section" className="hs-diary">
      <Bar w="45%" h={18} />
      <span className="hs-diary-grid" aria-hidden="true">
        {Array.from({ length: 14 }, (_, index) => (
          <Bar key={index} h={58} r={10} />
        ))}
      </span>
    </Skeleton>
  );
}

/** A conversation: the customer's name and a few bubbles from each side. */
export function ThreadSkeleton() {
  return (
    <Skeleton label="Loading the messages">
      <Bar w="50%" h={24} />
      <Bar w="70%" h={44} r={14} mt={8} />
      <span className="hs-skel-end" aria-hidden="true">
        <Bar w="55%" h={44} r={14} />
      </span>
      <Bar w="62%" h={64} r={14} />
      <span className="hs-skel-end" aria-hidden="true">
        <Bar w="40%" h={44} r={14} />
      </span>
    </Skeleton>
  );
}

/** A page of cards under a title: his pay, his working days, a quote to check. */
export function CardsSkeleton({ label, cards = 2 }: { label: string; cards?: number }) {
  return (
    <Skeleton label={label}>
      <Bar w="45%" h={30} />
      <Bar w="80%" h={13} />
      {Array.from({ length: cards }, (_, index) => (
        <Bar key={index} h={132} r={16} mt={index ? 0 : 6} />
      ))}
    </Skeleton>
  );
}
