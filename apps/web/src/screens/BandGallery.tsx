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
import { Section } from '../ui/chrome';

const PHOTO = '/__photo/dripping-tap.jpg'; // served by the photo command; absent elsewhere, so the picture is only a grey tile

const OBLIGATION: Obligation = {
  subjects: ['Test Customer', '14 Elm Road'],
  accountableRole: 'Operator',
  dueAt: 'Today 14:00',
  nextAction: 'Return the call',
  closureEvidence: 'A call note on the job',
};

function Blocks() {
  return (
    <>
      <Facts
        eyebrow="Facts"
        title="Call the customer back about the dripping tap"
        obligation={OBLIGATION}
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
          { key: 'Bring', value: '35mm ceramic cartridge, PTFE tape' },
        ]}
      />
      <ReadNote
        by="Handy's read"
        text="The tap drips again since last night. A return visit is booked under the guarantee."
      />
      <Evidence
        eyebrow="Evidence"
        items={[
          { caption: 'Customer photo', src: PHOTO, alt: 'A dripping tap' },
          { caption: 'Finish, Monday' },
        ]}
      />
      <MessageQuote from="Test Customer" at="08:12" text="Can I still use the sink until Thursday?" />
      <Options
        eyebrow="Options"
        note="The call stays on the job."
        options={[
          { id: 'call', label: 'Return call →' },
          { id: 'other', label: 'Handled another way', quiet: true },
        ]}
      />
      <JobTable
        eyebrow="Job table"
        columns={['Job', 'Home', 'Day']}
        rows={[
          { id: 'a', cells: ['Replace tap cartridge', '14 Elm Road', 'Thu 10:00'] },
          { id: 'b', cells: ['Fit curtain pole', '3 Birch Lane', 'Thu 14:00'] },
        ]}
      />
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
      <StepTimeline
        eyebrow="Timeline"
        steps={[
          { label: 'Hang mirror', detail: 'In quote v3', state: 'done' },
          { label: 'Mount TV', detail: 'Photo asked', at: 'due 14:00', state: 'waiting' },
          { label: 'Tap washer', state: 'running' },
          { label: 'Travel and setup', state: 'next' },
        ]}
      />
      <Checklist
        eyebrow="Checklist"
        lines={[
          { text: 'Isolation valve is under the sink, on the left', source: 'her photo', done: true },
          { text: 'Mixer tap with a ceramic cartridge', source: 'fitted Monday' },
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
  );
}

export function BandGallery() {
  return (
    <Section title="Headline band" about="The frame and every block, on invented values.">
      <div className="gl-band-pair">
        <div className="gl-band-phone" aria-label="Phone width">
          <BandFrame
            headline={{
              label: 'Your next stop',
              lead: 'Leaking kitchen tap,',
              accent: 'Thursday 10:00',
              sub: '14 Elm Road · guarantee return',
            }}
            tabs={{ tabs: ['Feed', 'Work', 'Today', 'Messages', 'Me'], active: 'Today' }}
          >
            <Blocks />
          </BandFrame>
        </div>
        <div className="gl-band-wide" aria-label="Computer width">
          <BandFrame
            headline={{
              label: '8am brief · Wednesday',
              lead: '2 things',
              accent: 'need you.',
              sub: 'One call and the weekly pay run are yours.',
            }}
          >
            <Blocks />
          </BandFrame>
        </div>
      </div>
    </Section>
  );
}
