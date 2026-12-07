/**
 * The landlord offer page: the monthly plan, the founding offer and the work letting agents send. Its
 * figures are the plan's own, read from the contracts, and nothing on it has a clock. It offers no gas
 * safety checks and no gas work, which Handy does not do.
 */
import { FOUNDING_OFFER, LANDLORD_PLAN } from '@handy-os/contracts';
import { BRAND_FACTS } from '../facts';
import type { LandingPage } from '../pages/landing';

const pounds = (pence: number) => `£${pence / 100}`;
const fee = pounds(LANDLORD_PLAN.monthlyFeePence);
const { minimumMonths, coolingOffDays, spendingLimitPence, emergencyLimitPence } = LANDLORD_PLAN;

export const propertyManagers: LandingPage = {
  path: 'landlords',
  title: 'Landlord Maintenance Plan in Nottingham & Derby | {brand}',
  description: `A monthly plan for landlords in Nottingham and Derby: ${fee} a home. Your tenants message us, you see a fixed price first and say yes. The first ${FOUNDING_OFFER.homes} homes get their first month free.`,
  eyebrow: 'Handy Landlord Plan',
  h1: 'Your tenants message us. You just say yes.',
  lede: `${fee} a month for each home. Tenants report repairs to us at any hour, you see a fixed price first, and every home has a record of what was done.`,
  sections: [
    {
      heading: 'Repairs, the usual way and with us',
      lead: 'Most of the work in a repair is chasing. Here is who does it.',
      compare: {
        left: {
          title: 'The usual way',
          points: [
            'The tenant messages you, then again',
            'You ask for photos and details',
            'You find a tradesperson',
            'You wait for a quote',
            'You approve it and pass it on',
            'You sort out access with the tenant',
            'You chase to find out if it was done',
            'You pay and file the invoice',
          ],
        },
        right: {
          title: 'With the Handy Landlord Plan',
          points: [
            'The tenant messages us, any hour',
            'We ask what we need and send you a fixed price',
            'You tap yes, or it is booked within the limit you set',
            'We arrange access, do the work and keep the record',
          ],
        },
      },
    },
    {
      heading: 'Why the chasing is worth handing over',
      paragraphs: [
        'Of renters who had an emergency repair, 68% waited more than 24 hours for their letting agent (Citizens Advice, 3 June 2026). Of renters who complained about a repair, 46% were unhappy with the answer (English Housing Survey 2024–25).',
        'Awaab’s Law is being extended to private rentals. The consultation closes on 18 December 2026, and the earliest start is in 2027.',
      ],
    },
    {
      heading: `What you get for ${fee} a month`,
      lead: 'For each home, VAT included.',
      items: [
        { title: 'Tenants message us, any hour', text: 'You see each price before the work.' },
        { title: 'Two planned visits a year', text: 'Each with up to one hour of small fixes.' },
        { title: 'A record of the home', text: 'Visit reports, photos, papers, repairs and what they cost.' },
        {
          title: 'Spending limits you set',
          text: `At or under your limit we book the repair, take the deposit from your saved card and tell you. It starts at ${pounds(spendingLimitPence)}, or ${pounds(emergencyLimitPence)} in an emergency, and you can set either to £0.`,
        },
      ],
    },
    {
      heading: `The first ${FOUNDING_OFFER.homes} homes get their first month free`,
      tone: 'amber',
      paragraphs: [
        `Join the plan and your first month is free for each of the first ${FOUNDING_OFFER.homes} homes. We count the homes that have joined, so the number left on the form is the true one. A free home’s first visit is booked once its first month is paid. When ${FOUNDING_OFFER.homes} homes have joined, it is over.`,
        `You still have ${coolingOffDays} days to change your mind, and the plan lasts at least ${minimumMonths} months.`,
      ],
    },
    {
      heading: 'Who does the work',
      items: [{ title: BRAND_FACTS.insuredShort }, { title: BRAND_FACTS.vetting }],
    },
    {
      heading: 'How it works',
      tone: 'dark',
      steps: [
        { title: 'Tell us who you are', text: 'A two-minute form. We text you your own page.' },
        {
          title: 'Add your homes and tenants',
          text: 'A few slides, one home at a time. We welcome each tenant for you.',
        },
        { title: 'Save your card', text: 'Choose your homes, agree the terms and start the plan.' },
      ],
    },
    {
      heading: 'Before you join',
      items: [
        {
          title: 'Repairs have their own price',
          text: 'The monthly fee does not pay for them. It is not insurance.',
        },
        {
          title: `At least ${minimumMonths} months`,
          text: `For your first ${minimumMonths} months you ask us to price each repair first. You can say no to any price.`,
        },
        {
          title: `${coolingOffDays} days to change your mind`,
          text: 'Cancel and we pay back every monthly fee.',
        },
        { title: 'No gas work', text: 'Use a Gas Safe registered engineer for gas and boilers.' },
        { title: 'No promise of night call-outs' },
      ],
    },
    {
      heading: 'Repairs and other work',
      lead: 'On the plan or not, we take on:',
      items: [
        { title: 'Leaks and burst pipes' },
        { title: 'Electrical faults and EICR certificates' },
        { title: 'Broken locks and doors' },
        { title: 'End-of-tenancy work', text: 'Painting, cleaning and repairs.' },
        { title: 'General repairs, painting and fitting' },
      ],
    },
    {
      heading: 'Letting agents and block managers',
      paragraphs: [
        'Send us the work order. We contact the tenant and book the slot, and photos and the invoice follow the job.',
      ],
    },
  ],
  faq: [
    {
      q: 'Does the monthly fee pay for repairs?',
      a: 'No. Each repair has its own price, which we send you before the work. The fee pays for the planned visits and the service.',
    },
    {
      q: 'How does the free first month work?',
      a: `The first ${FOUNDING_OFFER.homes} homes to join have their first month free. Nothing is taken when you join for those homes, and the first ${fee} is taken a month later.`,
    },
    {
      q: 'Can I leave?',
      a: `Yes, on your own page. In your first ${minimumMonths} months the plan ends when those months end. After that it ends at the end of the month you have paid for.`,
    },
    {
      q: 'Do you do gas safety checks?',
      a: 'No. We do no gas work.',
    },
  ],
  cta: {
    headline: `One plan for each home, ${fee} a month.`,
    sub: 'Tell us about your homes and we will text you your own page.',
  },
};
