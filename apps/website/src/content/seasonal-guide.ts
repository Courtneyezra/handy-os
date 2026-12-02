import type { LandingPage } from '../pages/landing';

export const seasonalGuide: LandingPage = {
  path: 'seasonal-guide',
  title: 'Seasonal Home Maintenance Guide for Derby | {brand}',
  description:
    'A seasonal guide to looking after your home: the winter checks that protect gutters, radiators and draughty frames, from the team at {brand}.',
  eyebrow: 'Seasonal guide',
  h1: 'The Derby Homekeeper: looking after your home through winter',
  lede: 'Home maintenance is not a chore, it is an investment. Our seasonal collections keep your home safe, warm and valuable.',
  sections: [
    {
      heading: 'The winter menu',
      lead: 'Curated for January to March.',
      items: [
        {
          title: 'The exterior shell defence',
          text: 'A thorough clearance of guttering and downpipes to prevent damp getting in.',
        },
        {
          title: 'The radiator revival',
          text: 'A full system bleed and inhibitor check so your boiler runs efficiently through the freeze.',
        },
        {
          title: 'The draught sealant suite',
          text: 'Silicone sealing of window frames and door jambs to keep heat in and bills down.',
        },
      ],
    },
    {
      heading: 'A quick home health check',
      lead: 'Tick these off honestly. Every gap is a job worth doing before the cold sets in.',
      items: [
        { title: 'I have cleared my gutters in the last 6 months' },
        { title: 'My boiler has been serviced in the last 12 months' },
        { title: 'None of my taps drip' },
        { title: 'I have checked my external brickwork for pointing gaps' },
        { title: 'My radiators are hot from top to bottom' },
      ],
    },
  ],
  cta: {
    headline: 'Want the winter jobs done in one visit?',
    sub: 'Tell us what your home needs and we will send a fixed quote.',
  },
};

export default seasonalGuide;
