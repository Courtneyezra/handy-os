/**
 * The landlord page: the monthly plan, and the work letting agents send. Its figures are the plan's
 * own. It offers no gas safety checks and no gas work, which Handy does not do.
 */
import { LANDLORD_PLAN } from '@handy-os/contracts';
import type { LandingPage } from '../pages/landing';

const pounds = (pence: number) => `£${pence / 100}`;
const fee = pounds(LANDLORD_PLAN.monthlyFeePence);
const { minimumMonths, coolingOffDays, spendingLimitPence, emergencyLimitPence } = LANDLORD_PLAN;

export const propertyManagers: LandingPage = {
  path: 'property-managers',
  title: 'Landlord Maintenance Plan in Nottingham & Derby | {brand}',
  description: `A monthly plan for landlords in Nottingham and Derby: ${fee} a home, two planned visits a year, tenants report repairs to us and you see each price first.`,
  eyebrow: 'Landlords',
  h1: `Your lets looked after for ${fee} a month each`,
  lede: 'Your tenants report repairs to us. You see each price before the work, and every home has a record of what was done.',
  sections: [
    {
      heading: 'What each home gets',
      lead: `${fee} a month for each home, VAT included.`,
      items: [
        { title: 'Two planned visits a year', text: 'Each with up to one hour of small fixes.' },
        { title: 'Tenants report repairs to us', text: 'We send you each price before the work.' },
        { title: 'A record of the home', text: 'Visit reports, photos, papers, repairs and what they cost.' },
        {
          title: 'Spending limits you set',
          text: `At or under your limit we book the repair, take the deposit from your saved card and tell you. It starts at ${pounds(spendingLimitPence)}, or ${pounds(emergencyLimitPence)} in an emergency, and you can set either to £0.`,
        },
      ],
    },
    {
      heading: 'How it works',
      tone: 'dark',
      steps: [
        { title: 'Call to join', text: 'We set up your page and add your homes.' },
        { title: 'Save your card', text: 'Choose your homes, agree the terms and pay the first month.' },
        {
          title: 'Book the first visits',
          text: 'Pick a day for each home. Later visits are planned for you.',
        },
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
    sub: 'Tell us about your homes and we will set up your page.',
  },
};
