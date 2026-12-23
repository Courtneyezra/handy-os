/**
 * The component sheet: the two looks the screen rebuild draws from (DESIGN.md), then every
 * design-system component as today's screens draw it, on invented data, so a build can be looked at.
 * Not a product screen: nothing here is a person's job, and the trust line is not shown.
 */
import {
  Avatar,
  Button,
  Card,
  CheckItem,
  Chip,
  Cover,
  customerLook,
  ExceptionCard,
  Funnel,
  KeyValue,
  Kpi,
  Message,
  Meter,
  OfferClock,
  Photos,
  ProgressSteps,
  QuotePrice,
  Screen,
  SlotPicker,
  staffLook,
  TabBar,
  Timeline,
  TimeStepper,
  TopBar,
  Wordmark,
} from '@handy-os/ui';
import { useState } from 'react';
import { PageTitle, Section } from '../ui/chrome';
import { BandGallery } from './BandGallery';
import './gallery.css';

const SLOTS = [
  { day: 'Thu 8 Oct', window: 'Morning' },
  { day: 'Thu 8 Oct', window: 'Afternoon' },
  { day: 'Fri 9 Oct', window: 'All day' },
];

function Swatches({ colors }: { colors: readonly { name: string; value: string }[] }) {
  return (
    <ul className="gl-swatches">
      {colors.map((color) => (
        <li key={color.name}>
          <i style={{ background: color.value }} />
          <span>{color.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Specimens({
  styles,
}: {
  styles: readonly { name: string; fontSize: string; fontWeight: number; lineHeight: number }[];
}) {
  return (
    <ul className="gl-type">
      {styles.map(({ name, fontSize, fontWeight, lineHeight }) => (
        <li key={name} style={{ fontSize, fontWeight, lineHeight }}>
          {name} {fontSize}: a tap that drips
        </li>
      ))}
    </ul>
  );
}

function StaffSample({ theme }: { theme: 'dark' | 'light' }) {
  return (
    <div className="hs-bens-desk gl-staff" data-theme={theme}>
      <Screen surface="internal" className="hb-screen" style={{ minHeight: 0 }}>
        <div className="gl-pad hs-stack">
          <h3>Staff look, {theme}</h3>
          <Swatches colors={staffLook.colors.map(({ name }) => ({ name, value: `var(--desk-${name})` }))} />
          <Specimens styles={staffLook.type} />
          <Card className="hs-stack">
            <div className="hs-row">
              <Chip tone="a">Needs you</Chip>
              <Chip tone="g">Booked</Chip>
              <Chip tone="r">Complaint</Chip>
              <Chip tone="s">Quoted</Chip>
            </div>
            <p>Test Customer asks about an invented kitchen tap.</p>
            <input aria-label={`Reply, ${theme}`} placeholder="Reply to Test Customer" />
            <div className="hs-row">
              <Button variant="amber" block={false}>
                Send the quote
              </Button>
              <Button variant="ghost" block={false}>
                Not now
              </Button>
            </div>
          </Card>
        </div>
      </Screen>
    </div>
  );
}

function CustomerSample({ slot, onSlot }: { slot: number; onSlot: (index: number) => void }) {
  return (
    <div className="gl-customer hs-look-customer">
      <Screen surface="customer" style={{ minHeight: 0 }}>
        <TopBar
          surface="customer"
          logo
          eyebrow="Your quote, Test"
          title="Taps fixed"
          right={
            <Button variant="line" block={false}>
              Message us
            </Button>
          }
        />
        <div className="hs-body hs-stack">
          <h3>Customer look</h3>
          <Swatches colors={customerLook.colors.map(({ name }) => ({ name, value: `var(--${name})` }))} />
          <Specimens styles={customerLook.type} />
          <QuotePrice amount="£204" eyebrow="Fixed price" note="Includes £34 VAT" />
          <SlotPicker slots={SLOTS} value={slot} onChange={onSlot} label="Pick a time" />
          <Button variant="hy">Pay £69 deposit</Button>
          <Card className="hs-stack">
            <CheckItem done title="Fixed price. The work agreed is included." />
            <CheckItem title="The shelves themselves" note="Not included" />
          </Card>
        </div>
      </Screen>
    </div>
  );
}

export function Gallery() {
  const [slot, setSlot] = useState(0);
  const [minutes, setMinutes] = useState(90);
  const [tab, setTab] = useState(0);
  const [asked, setAsked] = useState(false);

  return (
    // The sheet takes the wide frame's whole row, so the two staff themes sit side by side.
    <div className="hs-stack hs-span">
      <PageTitle title="Components" about="The design system, on invented data." />

      <Section title="Staff look">
        <div className="gl-pair">
          <StaffSample theme="dark" />
          <StaffSample theme="light" />
        </div>
      </Section>

      <Section title="Customer look">
        <CustomerSample slot={slot} onSlot={setSlot} />
      </Section>

      <BandGallery />

      <Cover title="Handy OS" tag="Below: every component as today’s screens draw it." />

      <Section title="Customer surface">
        <Screen surface="customer" style={{ minHeight: 0, borderRadius: 22, overflow: 'hidden' }}>
          <TopBar
            surface="customer"
            logo
            eyebrow="Your quote, Test"
            title="Taps fixed"
            right={
              <Button variant="line" block={false}>
                Message us
              </Button>
            }
          />
          <div className="hs-body hs-stack">
            <QuotePrice amount="£204" eyebrow="Fixed price" note="Includes £34 VAT" />
            <SlotPicker slots={SLOTS} value={slot} onChange={setSlot} label="Pick a time" />
            <Button variant="hy">Pay £69 deposit</Button>
          </div>
        </Screen>
      </Section>

      <Section title="Wordmark and type">
        <Wordmark />
        <Wordmark onLight />
        <Avatar initials="TH" size={56} />
      </Section>

      <Section title="Buttons">
        <div className="hs-row">
          <Button variant="hy" block={false}>
            Book
          </Button>
          <Button variant="navy" block={false}>
            Navy
          </Button>
          <Button variant="line" block={false}>
            Line
          </Button>
          <Button variant="amber" block={false}>
            Amber
          </Button>
          <Button variant="dark" block={false}>
            Dark
          </Button>
          <Button variant="slate" block={false}>
            Slate
          </Button>
          <Button variant="ghost" block={false}>
            Ghost
          </Button>
          <Button variant="red" block={false}>
            Red
          </Button>
        </div>
      </Section>

      <Section title="Chips">
        <div className="hs-row">
          <Chip tone="a">Answer by 9:00</Chip>
          <Chip tone="g">Accepted</Chip>
          <Chip tone="r">Complaint</Chip>
          <Chip tone="s">Quoted</Chip>
          <Chip tone="d">Held</Chip>
        </div>
      </Section>

      <Section title="Cards, price and checks">
        <Card className="hs-stack">
          <CheckItem done title="Fixed price. The work agreed is included." />
          <CheckItem title="The shelves themselves" note="Not included" />
        </Card>
        <Card tone="note">A note on invented work, for Test Handyman.</Card>
        <div className="hs-row">
          <Kpi label="Open jobs" value="2" note="Invented" />
          <Kpi label="Needs you" value="1" note="A complaint" hot />
        </div>
        <KeyValue
          rows={[
            ['When', 'Thu 8 Oct, morning'],
            ['Your pay', '£80.00'],
          ]}
        />
      </Section>

      <Section title="Offer and time">
        <OfferClock seconds={24 * 60 + 18} />
        <OfferClock seconds={12 * 60} paused />
        <TimeStepper
          title="Fix the dripping kitchen tap"
          aiMinutes={90}
          minutes={minutes}
          step={15}
          onChange={setMinutes}
          onAskBen={() => setAsked(true)}
        />
        {asked ? <p>Asked Ben, on this invented line.</p> : null}
        <ProgressSteps current={1} steps={['On my way', 'Arrived', 'Complete']} />
      </Section>

      <Section title="A day and a queue">
        <Timeline
          items={[
            {
              time: '9:00',
              title: 'Test Handyman, first call',
              pay: '£80',
              meta: 'About 2 miles',
              chip: { tone: 'g', text: 'Accepted' },
            },
            { time: '11:30', title: 'Shelves, invented', pay: '£60', meta: '18 min drive', open: true },
          ]}
          legs={['18 min drive']}
        />
        <Meter value={140} max={200} label="Pay towards the £200 aim" />
        <ExceptionCard
          kind="unassigned"
          rank={1}
          waited="Waiting 2 hours"
          title="Nobody has taken this invented job"
          detail="For Test Customer"
        >
          <p>What happened: the offer went out and nobody answered.</p>
        </ExceptionCard>
        <Funnel
          rows={[
            { label: 'Enquiries', value: 8 },
            { label: 'Quoted', value: 5 },
            { label: 'Booked', value: 3 },
          ]}
        />
      </Section>

      <Section title="Photos and messages">
        <Photos
          items={[
            { label: 'Kitchen tap, not available to view yet' },
            { label: 'Shelf wall, not available to view yet' },
          ]}
        />
        <Message from="them" meta="Test Customer · 9:02">
          The tap is still dripping.
        </Message>
        <Message from="me" meta="Test Handyman · 9:14">
          I can come Thursday morning.
        </Message>
      </Section>

      <Section title="Tabs">
        <TabBar tabs={['Today', 'This week']} current={tab} onChange={setTab} label="Gallery samples" />
      </Section>
    </div>
  );
}
