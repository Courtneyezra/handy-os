import type { LandingPage } from '../pages/landing';

export const cleaning: LandingPage = {
  path: 'cleaning',
  title: 'Cleaning Services in Nottingham & Derby | {brand}',
  description:
    'Residential, commercial and specialist cleaning across Nottingham and Derby. Vetted, DBS-checked and insured, with a fixed quote and a satisfaction guarantee.',
  eyebrow: 'Cleaning in Nottingham and Derby',
  h1: 'Our cleaning services',
  lede: 'Residential, commercial and specialist cleaning. Text or call, we quote, we clean.',
  sections: [
    {
      heading: 'Residential cleaning',
      lead: 'Homes that sparkle, hassle-free.',
      items: [
        { title: 'End-of-tenancy clean', text: 'Deep clean to deposit-return standard.' },
        { title: 'Deep clean', text: 'Top-to-bottom intensive clean.' },
        { title: 'Regular domestic clean', text: 'Weekly or fortnightly maintenance.' },
        { title: 'Spring clean', text: 'Seasonal refresh for your entire home.' },
      ],
    },
    {
      heading: 'Commercial cleaning',
      lead: 'Professional spaces, professional results.',
      items: [
        { title: 'Office cleaning', text: 'Daily, weekly or one-off office cleans.' },
        { title: 'Retail space', text: 'Shopfloor and stockroom cleaning.' },
        { title: 'Post-construction clean' },
        { title: 'Communal areas', text: 'Hallways, stairwells and shared spaces.' },
      ],
    },
    {
      heading: 'Specialist cleaning',
      lead: 'Targeted services for tough jobs.',
      items: [
        { title: 'Oven cleaning', text: 'Professional degreasing and restore.' },
        { title: 'Carpet cleaning', text: 'Hot-water extraction deep clean.' },
        { title: 'Window cleaning', text: 'Interior and exterior, any access.' },
        { title: 'Pressure washing', text: 'Driveways, patios, decking and fencing.' },
      ],
    },
    {
      heading: 'How it works',
      steps: [
        { title: 'Text or call', text: 'Tell us what you need: WhatsApp a photo or give us a quick call.' },
        { title: 'We quote', text: 'Get a clear, fixed price with no hidden fees and no hourly surprises.' },
        { title: 'We clean', text: 'Our vetted team arrives on time and leaves your space spotless.' },
      ],
    },
    {
      heading: 'Why choose us',
      items: [
        { title: '£2M public liability', text: 'Fully insured for your peace of mind.' },
        { title: 'Vetted and DBS-checked', text: 'Every cleaner background-checked and referenced.' },
        { title: 'Same-week booking', text: 'Fast turnaround when you need it.' },
        { title: 'Consistent teams', text: 'The same trusted faces each visit.' },
        { title: 'Satisfaction guaranteed', text: 'Not happy? We come back and fix it, free.' },
      ],
    },
  ],
  faq: [
    {
      q: 'What areas do you cover?',
      a: 'We cover Nottingham, Derby and surrounding areas within a 20-mile radius.',
    },
    {
      q: 'Do you bring your own equipment and products?',
      a: 'Yes. Our teams arrive fully equipped with professional-grade products and equipment. No need to provide anything.',
    },
    {
      q: 'How much does a clean cost?',
      a: "Pricing depends on the type and size of clean. WhatsApp us a few details and we'll send a fixed quote within minutes, with no hidden fees.",
    },
    {
      q: 'Are your cleaners insured?',
      a: 'Yes. We carry £2M public liability insurance and all team members are vetted and DBS-checked.',
    },
    {
      q: 'Can I book a one-off clean or do I need a contract?',
      a: "Both. We're happy to do one-off cleans or set up a regular schedule, whatever suits you.",
    },
    {
      q: "What if I'm not happy with the clean?",
      a: "We guarantee our work. If anything isn't right, let us know within 24 hours and we'll come back to fix it, free of charge.",
    },
  ],
  cta: {
    headline: 'Ready for a spotless space?',
    sub: 'Nottingham and Derby. Tell us what you need and we will send a fixed quote.',
  },
};

export default cleaning;
