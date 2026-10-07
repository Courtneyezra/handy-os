import type * as React from 'react';
type Kids = { children?: React.ReactNode; className?: string; style?: React.CSSProperties };
export interface ScreenProps extends Kids { surface?: 'customer' | 'internal' | 'dark' }
export declare function Screen(p: ScreenProps): React.ReactElement;
export declare function Body(p: Kids): React.ReactElement;
export interface TopBarProps extends Kids { surface?: 'customer' | 'internal'; logo?: boolean; eyebrow?: React.ReactNode; title?: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }
export declare function TopBar(p: TopBarProps): React.ReactElement;
export interface WordmarkProps { onLight?: boolean; className?: string }
export declare function Wordmark(p: WordmarkProps): React.ReactElement;
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** hy = customer primary · navy, line = customer secondary · amber = internal primary · dark = decision on a light card · slate = on dark · ghost = secondary/Decline · red = destructive */
  variant?: 'hy' | 'navy' | 'line' | 'amber' | 'dark' | 'slate' | 'ghost' | 'red';
  size?: 'md' | 'sm' | 'lg';
  /** grows to fill its row unless false */
  block?: boolean;
  busy?: boolean;
}
export declare function Button(p: ButtonProps): React.ReactElement;
export interface ChipProps extends Kids { tone?: 'a' | 'g' | 'r' | 's' | 'd' }
export declare function Chip(p: ChipProps): React.ReactElement;
export interface CardProps extends Kids { tone?: 'plain' | 'total' | 'decision' | 'limit' | 'note' | 'ask' | 'quiet' | 'input'; as?: keyof JSX.IntrinsicElements }
export declare function Card(p: CardProps): React.ReactElement;
export interface QuotePriceProps { amount: number | string; eyebrow?: string; note?: string }
export declare function QuotePrice(p: QuotePriceProps): React.ReactElement;
export interface SlotPickerProps { slots: { day: string; window: string }[]; value?: number; onChange?: (i: number) => void; label?: string }
export declare function SlotPicker(p: SlotPickerProps): React.ReactElement;
export interface AvatarProps { initials: string; size?: number; bg?: string; color?: string }
export declare function Avatar(p: AvatarProps): React.ReactElement;
export interface PhotosProps { items: ({ src: string; alt: string } | { label: string })[]; size?: number }
export declare function Photos(p: PhotosProps): React.ReactElement;
export interface OfferClockProps { seconds: number; total?: number; paused?: boolean; className?: string }
export declare function OfferClock(p: OfferClockProps): React.ReactElement;
export interface TimeStepperProps extends Kids { title: React.ReactNode; aiMinutes: number; minutes?: number; step?: number; min?: number; max?: number; onChange?: (m: number) => void; onAskBen?: () => void }
export declare function TimeStepper(p: TimeStepperProps): React.ReactElement;
export interface ProgressStepsProps { current?: number; steps?: string[] }
export declare function ProgressSteps(p: ProgressStepsProps): React.ReactElement;
export interface CheckItemProps extends Kids { done?: boolean; title?: React.ReactNode; note?: React.ReactNode }
export declare function CheckItem(p: CheckItemProps): React.ReactElement;
export interface TimelineProps { items: { time: string; title: string; pay: string; meta?: string; chip?: { tone: ChipProps['tone']; text: string }; open?: boolean }[]; legs?: string[] }
export declare function Timeline(p: TimelineProps): React.ReactElement;
export interface MeterProps { value: number; max: number; label: string; style?: React.CSSProperties }
export declare function Meter(p: MeterProps): React.ReactElement;
export interface MessageProps { from?: 'me' | 'them' | 'ai' | 'held'; meta?: React.ReactNode; footer?: React.ReactNode; children?: React.ReactNode }
export declare function Message(p: MessageProps): React.ReactElement;
export interface ExceptionCardProps { kind: 'complaint' | 'unassigned' | 'range' | 'quality'; rank: number; waited: string; title: React.ReactNode; detail?: React.ReactNode; label?: string; actions?: React.ReactNode; children?: React.ReactNode }
export declare function ExceptionCard(p: ExceptionCardProps): React.ReactElement;
export interface KpiProps { label: string; value: React.ReactNode; note?: string; hot?: boolean }
export declare function Kpi(p: KpiProps): React.ReactElement;
export interface FunnelProps { rows: { label: string; value: number }[] }
export declare function Funnel(p: FunnelProps): React.ReactElement;
export interface KeyValueProps { rows: [React.ReactNode, React.ReactNode][]; style?: React.CSSProperties }
export declare function KeyValue(p: KeyValueProps): React.ReactElement;
export interface TabBarProps { tabs: string[]; current?: number; onChange?: (i: number) => void; label?: string }
export declare function TabBar(p: TabBarProps): React.ReactElement;
