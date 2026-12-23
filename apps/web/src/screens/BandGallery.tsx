/**
 * The Headline band kit on invented values (HAO-1654, part band-kit): every screen block inside the
 * band frame, drawn once at a phone's width and once at a computer's. Not a product screen.
 */
import {
  BandFrame,
  BarCounts,
  Checklist,
  CountTiles,
  Evidence,
  Facts,
  JobTable,
  KeyValues,
  MessageQuote,
  Options,
  PartsList,
  ProofSlots,
  ReadNote,
  StepTimeline,
  type Obligation,
} from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Section } from '../ui/chrome';

const PHOTO = '/__photo/dripping-tap.jpg'; // served by the photo command; absent elsewhere, so the picture is only a grey tile

const OBLIGATION: Obligation = {
  subjects: ['Test Customer', '14 Elm Road'],
  accountableRole: 'Operator',
  dueAt: 'Today 14:00',
  nextAction: 'Return the call',
  closureEvidence: 'A call note on the job',
};

const SCREENS: readonly {
  name: string;
  headline: { label: string; lead: string; accent: string; sub: string };
  blocks: () => ReactNode;
}[] = [
  {
    name: 'Facts',
    headline: {
      label: 'Call · 1 of 2',
      lead: 'Call back about',
      accent: 'the tap.',
      sub: '14 Elm Road · asked at 08:12',
    },
    blocks: () => (
      <>
        <Facts
          eyebrow="Facts"
          facts={[
            { text: 'Fitted Monday', done: true },
            { text: 'Return booked Thursday 10:00', done: true },
            { text: 'Guarantee applies' },
          ]}
        />
        <KeyValues
          eyebrow="Key values"
          items={[
            { key: 'Work', value: 'Replace tap cartridge' },
            { key: 'Bring', value: '35mm ceramic cartridge' },
          ]}
        />
      </>
    ),
  },
  {
    name: 'Obligation',
    headline: { label: 'Oversee', lead: 'What Handy read,', accent: 'with proof.', sub: 'From the record' },
    blocks: () => (
      <ReadNote
        by="Handy's read"
        text="The tap drips again since last night. A return visit is booked under the guarantee."
        obligation={OBLIGATION}
      />
    ),
  },
  {
    name: 'Evidence',
    headline: { label: 'Oversee', lead: 'Her photo,', accent: 'her words.', sub: 'Kept on the job' },
    blocks: () => (
      <>
        <Evidence
          eyebrow="Evidence"
          items={[
            { caption: 'Customer photo', src: PHOTO, alt: 'A dripping tap' },
            { caption: 'Finish, Monday' },
          ]}
        />
        <MessageQuote from="Test Customer" at="08:12" text="Can I still use the sink until Thursday?" />
      </>
    ),
  },
  {
    name: 'Options',
    headline: { label: 'Operate', lead: '2 things', accent: 'need you.', sub: 'One call, one pay run' },
    blocks: () => (
      <>
        <Options
          eyebrow="Options"
          options={[
            { id: 'call', label: 'Return call →' },
            { id: 'other', label: 'Handled another way', quiet: true },
          ]}
        />
      </>
    ),
  },
  {
    name: 'Job table',
    headline: {
      label: 'Oversee',
      lead: 'All jobs,',
      accent: 'with the proof.',
      sub: 'Every row opens its job',
    },
    blocks: () => (
      <JobTable
        eyebrow="Job table"
        columns={['Job', 'Home', 'Day']}
        rows={[
          { id: 'a', cells: ['Tap cartridge', '14 Elm Road', 'Thu 10:00'] },
          { id: 'b', cells: ['Curtain pole', '3 Birch Lane', 'Thu 14:00'] },
        ]}
      />
    ),
  },
  {
    name: 'Counts',
    headline: { label: 'Since 8am', lead: '14 jobs', accent: 'handled.', sub: 'Counts from the record' },
    blocks: () => (
      <>
        <CountTiles
          tiles={[
            { label: 'Calls', count: 1 },
            { label: 'Complaints', count: 0 },
            { label: 'Sign-offs', count: 1 },
          ]}
        />
        <BarCounts
          eyebrow="Bar counts"
          bars={[
            { label: 'Quotes sent', count: 6 },
            { label: 'Paid', count: 4 },
            { label: 'Chased', count: 3 },
          ]}
        />
      </>
    ),
  },
  {
    name: 'Timeline',
    headline: {
      label: 'Job · 14 Elm Road',
      lead: '4 jobs,',
      accent: 'one visit.',
      sub: 'The TV mount waits on a photo',
    },
    blocks: () => (
      <>
        <StepTimeline
          eyebrow="Timeline"
          steps={[
            { label: 'Hang mirror', state: 'done' },
            { label: 'Mount TV', detail: 'Photo asked', at: 'due 14:00', state: 'waiting' },
            { label: 'Tap washer', state: 'running' },
          ]}
        />
      </>
    ),
  },
  {
    name: 'Checklist and proof',
    headline: { label: 'Your next stop', lead: 'Leaking tap,', accent: 'Thu 10:00.', sub: '14 Elm Road' },
    blocks: () => (
      <>
        <Checklist
          eyebrow="Checklist"
          lines={[
            { text: 'Isolation valve is under the sink', source: 'her photo', done: true },
            { text: 'Ceramic cartridge fitted', source: 'Monday' },
          ]}
        />
        <ProofSlots
          eyebrow="Proof slots"
          slots={[
            { label: 'Before', src: PHOTO, alt: 'Before' },
            { label: 'After' },
            { label: 'Water running' },
          ]}
        />
      </>
    ),
  },
  {
    name: 'Parts',
    headline: { label: 'Before you go', lead: 'Collect', accent: 'two parts.', sub: 'No prices shown' },
    blocks: () => (
      <>
        <PartsList
          eyebrow="Parts list"
          merchants={[
            {
              name: 'Test Merchant',
              branch: 'Beeston',
              lines: [{ item: '35mm ceramic cartridge', quantity: 1 }],
            },
            { name: 'Second Merchant', lines: [{ item: 'PTFE tape', quantity: 2 }] },
          ]}
        />
      </>
    ),
  },
];

const WIDTHS = ['Phone', 'Computer'] as const;

/** One screen at a time in a window-sized frame: the kit is composed to fit, never scrolled. */
export function BandGallery() {
  const [screen, setScreen] = useState(0);
  const [width, setWidth] = useState<(typeof WIDTHS)[number]>('Phone');
  const current = SCREENS[screen] ?? SCREENS[0]!;
  return (
    <Section
      title="Headline band"
      about="The frame and every block, on invented values, one screen at a time."
    >
      <div className="gl-band-controls hs-row" role="group" aria-label="Band screens">
        {WIDTHS.map((name) => (
          <button key={name} type="button" aria-pressed={name === width} onClick={() => setWidth(name)}>
            {name}
          </button>
        ))}
        {SCREENS.map((item, index) => (
          <button
            key={item.name}
            type="button"
            aria-pressed={index === screen}
            onClick={() => setScreen(index)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className={width === 'Phone' ? 'gl-band-phone' : 'gl-band-wide'} aria-label={`${width} width`}>
        <BandFrame
          headline={current.headline}
          tabs={
            width === 'Phone'
              ? { tabs: ['Feed', 'Work', 'Today', 'Messages', 'Me'], active: 'Today' }
              : undefined
          }
        >
          {current.blocks()}
        </BandFrame>
      </div>
    </Section>
  );
}
