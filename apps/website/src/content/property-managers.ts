import type { LandingPage } from '../pages/landing';

export const propertyManagers: LandingPage = {
  path: 'property-managers',
  title: 'Property Maintenance for Landlords & Agents in Nottingham & Derby | {brand}',
  description:
    'Maintenance for letting agents, landlords and block managers in Nottingham and Derby: we coordinate the tenant, book the slot and send photos and the invoice.',
  eyebrow: 'Property managers and landlords',
  h1: 'One trusted vendor for all your units',
  lede: 'We know how busy you are. Let us handle the tenants: send the job, we book the slot, and photos and the invoice follow.',
  sections: [
    {
      heading: 'How it works',
      tone: 'dark',
      steps: [
        { title: 'Send the job', text: 'Email us the work order or use the portal.' },
        { title: 'We coordinate', text: 'We contact the tenant and book the slot.' },
        { title: 'Job done', text: 'Photos and the invoice are sent immediately after.' },
      ],
    },
    {
      heading: 'Compliance and common jobs',
      lead: 'Everything you need to keep your portfolio compliant and tenants happy.',
      items: [
        { title: 'Gas safety checks (CP12)', text: 'Annual checks and servicing.' },
        { title: 'EICR electrical safety certificates' },
        { title: 'End-of-tenancy work', text: 'Painting, cleaning and repairs.' },
        { title: 'Lock changes', text: 'Security and access control.' },
        { title: 'General repairs, painting and fitting' },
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
        { title: 'Key pickup available' },
      ],
    },
  ],
  cta: {
    headline: 'One trusted vendor for all your units.',
    sub: 'From gas safety certificates to leaks, we handle it all. Send us the first job.',
  },
};
