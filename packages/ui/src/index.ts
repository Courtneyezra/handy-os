/**
 * @handy-os/ui
 *
 * The front end's one source of design tokens and components. Customer pages use the Handy Services
 * surface (navy, amber). Ben's desk and the founder view use the internal surface (slate, amber). The
 * handyman app uses the dark surface, in the staff look. Screens are `Screen`, then `TopBar`, then
 * `Body`, then cards, then `TabBar`.
 */
export { color, fontFamily, layout, radius, space, tokenSource, typeNames, typeStyle } from './tokens';
export type { TypeStyle } from './tokens';
export { customerLook, spacing, staffLook } from './looks';
export {
  Avatar,
  initialsOf,
  Body,
  Button,
  Card,
  CheckItem,
  Chip,
  Cover,
  ExceptionCard,
  Funnel,
  KeyValue,
  Kpi,
  Message,
  Meter,
  NoticeLink,
  OfferClock,
  Photos,
  ProgressSteps,
  QuotePrice,
  Screen,
  SlotPicker,
  TabBar,
  Timeline,
  TimeStepper,
  TopBar,
  Wordmark,
} from './components';
export type {
  AvatarProps,
  ButtonProps,
  CardProps,
  CheckItemProps,
  ChipProps,
  CoverProps,
  ExceptionCardProps,
  FunnelProps,
  KeyValueProps,
  KpiProps,
  MessageProps,
  MeterProps,
  NoticeLinkProps,
  OfferClockProps,
  PhotosProps,
  ProgressStepsProps,
  QuotePriceProps,
  ScreenProps,
  SlotPickerProps,
  TabBarProps,
  TimelineProps,
  TimeStepperProps,
  TopBarProps,
  WordmarkProps,
} from './components';
export {
  HandycamButton,
  HandycamMenu,
  HandycamMenuItem,
  HandycamSlot,
  HandymanChip,
  HandymanTabs,
  OutlineIcon,
  ProgressBar,
  RoundButton,
  Sheet,
  WorkCard,
} from './handyman';
export { CustomerPage } from './customer';
export type { CustomerPageProps } from './customer';
export { OfferAccepted } from './handyman';
export { WorkGroup } from './handyman';
export {
  BandFrame,
  BandTabs,
  BarCounts,
  Checklist,
  CountTiles,
  Evidence,
  Facts,
  Headline,
  JobTable,
  KeyValues,
  MessageQuote,
  ObligationStrip,
  Options,
  PartsList,
  PillButton,
  ProofSlots,
  ReadNote,
  StepTimeline,
} from './band';
export type {
  BandFrameProps,
  BandTabsProps,
  BarCountsProps,
  BlockProps,
  ChecklistProps,
  CountTilesProps,
  EvidenceProps,
  FactsProps,
  HeadlineProps,
  JobTableProps,
  KeyValuesProps,
  MessageQuoteProps,
  Obligation,
  OptionsProps,
  PartsListProps,
  ProofSlotsProps,
  ReadNoteProps,
  StepState,
  StepTimelineProps,
} from './band';
