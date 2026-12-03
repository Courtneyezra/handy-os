import type { LandingPage } from '../pages/landing';

export const businesses: LandingPage = {
  path: 'businesses',
  title: 'Commercial Handyman for Offices & Shops in Nottingham & Derby | {brand}',
  description:
    'Reliable maintenance for offices, shops and commercial premises in Nottingham and Derby: video quote, out-of-hours work and invoicing on 30-day terms.',
  eyebrow: 'Businesses and commercial premises',
  h1: 'Keep your business open and running',
  lede: 'Reliable maintenance that understands your bottom line. Discreet repairs, out-of-hours service and 30-day payment terms.',
  sections: [
    {
      heading: 'How it works',
      tone: 'dark',
      steps: [
        { title: 'Video quote', text: 'Send us a video of the issue for a fast price.' },
        { title: 'We fix it', text: 'We can work evenings and weekends to avoid disruption.' },
        { title: '30-day terms', text: 'We invoice you after the job is done.' },
      ],
    },
    {
      heading: 'What we repair',
      lead: 'Professional repairs for shops, offices and commercial spaces.',
      items: [
        { title: 'Office repairs', text: 'Desks, chairs and shelving.' },
        { title: 'Lighting', text: 'Bulb replacement and fixes.' },
        { title: 'Retail fittings', text: 'Shelving and display repair.' },
        { title: 'Staff facilities', text: 'Kitchen and toilet repairs.' },
      ],
    },
    {
      heading: 'Urgent repairs',
      tone: 'amber',
      lead: 'Common emergencies we handle:',
      items: [
        { title: 'Burst pipes and ceiling leaks' },
        { title: 'Electrical issues', text: 'Power outages and faults.' },
        { title: 'Security repairs', text: 'Broken locks and doors.' },
        { title: 'Heating failures', text: 'Boiler issues in winter.' },
      ],
    },
    {
      heading: 'What you can expect',
      items: [
        { title: 'We turn up when we say we will' },
        { title: 'No hidden charges, ever' },
        { title: 'Fully insured and DBS checked' },
      ],
    },
  ],
  cta: {
    headline: 'Keep your business open and running.',
    sub: 'Discreet repairs, out-of-hours service and 30-day payment terms.',
  },
};
