import type { LandingPage } from '../pages/landing';

const callCta = (headline: string): LandingPage['cta'] => ({
  headline,
  sub: 'Call or message us on WhatsApp. The office talks every applicant through it.',
});

export const RECRUITING_PAGES: LandingPage[] = [
  {
    path: 'careers',
    title: 'Handyman Jobs in Nottingham & Derby | {brand}',
    description:
      'Join {brand} as an employed handyman in Nottingham or Derby: a full diary, a company van, holiday, a pension and funded training. Call us to apply.',
    eyebrow: 'Careers',
    h1: 'Join us as a handyman',
    lede: 'A full diary every day. We handle all the sales and payments, you do the work.',
    sections: [
      {
        heading: 'Why switch to employment?',
        lead: 'See how life changes when you stop chasing work and start doing work.',
        compare: {
          left: {
            title: 'Self-employed reality',
            points: [
              'Chase leads, quote for free, hope they book',
              'A van costs £300 or more a month',
              'No holidays, no sick pay, no pension',
              'Chase payments and deal with bad debts',
              'Weekend work to fill gaps',
              'Feast or famine: quiet months hurt',
            ],
          },
          right: {
            title: 'Life at {brand}',
            points: [
              'A full diary every day: we handle all sales',
              'A branded company van provided',
              '28 days holiday, a pension and sick pay',
              'We handle all payments: you just do the work',
              'Monday to Friday, 8am to 5pm: weekends are yours',
              'Consistent work in a growing company',
            ],
          },
        },
      },
      {
        heading: 'What you get',
        items: [
          { title: 'A full diary every day', text: 'We handle all sales.' },
          { title: 'Company van', text: 'Branded and insured, with a fuel card.' },
          { title: '28 days holiday', text: 'Including bank holidays.' },
          { title: 'Company pension', text: '3% employer contribution.' },
          { title: 'Training', text: 'CSCS and asbestos funded.' },
          { title: 'Career growth', text: 'From first hire to team lead.' },
          { title: 'Monday to Friday, 8am to 5pm', text: 'Weekends are yours.' },
        ],
      },
      {
        heading: 'The work',
        items: [
          { title: 'Painting and decorating', text: 'The most common.' },
          { title: 'General fixing and mounting' },
          { title: 'Carpentry and door fitting' },
          { title: 'Silicone and sealant work' },
          { title: 'Minor electrical' },
          { title: 'Curtain and blind installation' },
          { title: 'Fencing and outdoor' },
        ],
      },
      {
        heading: 'What we look for',
        items: [
          { title: 'Full UK driving licence' },
          { title: 'Own basic hand tools' },
          { title: 'CSCS card', text: 'Or we will fund it.' },
          { title: 'Self-managing and reliable' },
          { title: 'Presentable and professional' },
        ],
      },
    ],
    cta: callCta('Ready to join?'),
  },
  {
    path: 'join',
    title: 'Join the Team: Booked Jobs for Tradespeople | {brand}',
    description:
      'Tell us when you are free and we send booked jobs with the rate attached. No bidding, no quoting and no chasing. Apply to work with {brand}.',
    eyebrow: 'For tradespeople',
    h1: 'A full calendar, with no admin',
    lede: 'No bidding. No quoting. No admin. Tell us when you are free and we send you the jobs.',
    sections: [
      {
        heading: 'How it works',
        steps: [
          {
            title: 'Tell us your availability',
            text: 'Morning, afternoon or a full day: we slot jobs around your existing work.',
          },
          {
            title: 'We send you booked jobs',
            text: 'A job card with the address, job type, duration and your rate. Accept or decline, your choice.',
          },
          { title: 'Complete and get paid', text: 'Finish the job and send a photo. We pay after sign-off.' },
        ],
      },
      {
        heading: 'What you get',
        items: [
          { title: 'Jobs assigned, not bid on', text: 'You do not compete with anyone.' },
          { title: 'Zero admin', text: 'We handle everything before and after the job.' },
          { title: 'See the rate before you say yes', text: 'No job is ever a surprise.' },
          { title: 'No-show protection', text: 'Every booking has a customer deposit.' },
        ],
      },
      {
        heading: 'Where this goes',
        lead: 'Everyone starts by proving the work. Turn up, do it right, and you climb.',
        items: [
          { title: 'Start on jobs', text: 'Overflow jobs offered to you as they come in.' },
          { title: 'Core trades', text: 'Priority in the routing and first pick of jobs.' },
          { title: 'Long-term trusted trades', text: 'The most trusted, long-term trades.' },
        ],
      },
    ],
    cta: callCta('Fill your diary with booked jobs'),
  },
  {
    path: 'apply',
    title: 'Apply to Work With Us | {brand}',
    description:
      'Apply to work with {brand} in Nottingham or Derby. Send your trade, area and availability and the office will be in touch.',
    eyebrow: 'Apply',
    h1: 'Apply to work with us',
    lede: 'Call us and tell us about your trade, your area and when you are free. The office talks to every applicant.',
    sections: [
      {
        heading: 'What to expect',
        steps: [
          { title: 'Apply', text: 'Call or message us on WhatsApp.' },
          { title: 'We check', text: 'We look at your references and insurance.' },
          {
            title: 'First job',
            text: 'Your first job is checked against our photo standard, like every job after it.',
          },
        ],
      },
    ],
    cta: callCta('Ready to apply?'),
  },
  {
    path: 'contractors',
    title: 'Trades: We Fill Your Diary | {brand}',
    description:
      'Solo tradespeople and crews: we fill your spare days with priced jobs in Nottingham and Derby. No bidding, no lead fees. Apply to {brand}.',
    eyebrow: 'Solo trades and crews',
    h1: 'We fill your diary',
    lede: 'Some weeks you turn work down. Others you beg for it. We fill the quiet days.',
    sections: [
      {
        heading: 'How it works',
        items: [
          { title: 'You never write a quote again', text: 'Jobs land priced.' },
          { title: 'We pay you, never the other way round', text: 'No subscription and no lead fees.' },
          { title: 'See every task priced before you commit' },
          { title: 'Keep your own clients', text: 'We fill your spare days, not your working life.' },
        ],
      },
      {
        heading: 'Solo or crew',
        paragraphs: [
          'Solo tradespeople are offered jobs that fit their area and skills, with no bidding: take it or leave it. Crews take larger blocks of work. We check you: references, public liability insurance and, for crews, employers’ liability.',
        ],
      },
    ],
    faq: [
      {
        q: 'Why is the roster capped?',
        a: 'We only take on trades against work we have already sold. When slots are full we waitlist, and open the next slot as sold volume grows.',
      },
      {
        q: 'What is the paid trial?',
        a: 'Your first job, at full rate. We check it against the photo standard like every job after it. Pass and the slot is yours; if not, you still get paid.',
      },
      {
        q: 'Do I compete for jobs?',
        a: 'No bidding. A job that fits your area and skills is offered to you. Take it or leave it.',
      },
      {
        q: 'Can I still take my own customers?',
        a: 'Yes. We fill your spare days, not your working life.',
      },
      {
        q: 'What if a customer complains?',
        a: 'We handle every customer conversation. You fix what needs fixing, to the photo standard. Never alone.',
      },
      {
        q: 'What about IR35 and tax?',
        a: 'It is a genuine business-to-business subcontract: your clients, your methods, your tools, and you invoice us. Ask your accountant and we will walk them through it.',
      },
    ],
    cta: callCta('Apply for a slot'),
  },
  {
    path: 'partner',
    title: 'Partner Programme for Tradespeople | {brand}',
    description:
      'Partners work under the {brand} brand and £2M insurance, with leads, quoting and payment handled for them. Learn how the partner programme works.',
    eyebrow: 'Partner programme',
    h1: 'Lose the admin. Keep the craft.',
    lede: 'You bring the craft, we bring the rest: leads, priced jobs, planned days and fast pay.',
    sections: [
      {
        heading: 'What partners get',
        items: [
          { title: 'Leads, brought to you', text: 'SEO, ads and a quoting engine feed you real jobs.' },
          { title: '£2M insured, one brand', text: 'You work under the company’s cover and brand.' },
          { title: 'Quoting done for you', text: 'Every job is priced before you arrive.' },
          { title: 'Materials on our card', text: 'You never front your own cash for materials.' },
          {
            title: 'Route-optimised days',
            text: 'Jobs are grouped by area and slotted into your open days.',
          },
          { title: 'Paid after sign-off', text: 'No 30-day invoices and no chasing.' },
        ],
      },
    ],
    cta: callCta('Become a partner'),
  },
  {
    path: 'partner-info',
    title: 'Run a Territory: Territory Partner Opportunity | {brand}',
    description:
      'Run an exclusive territory with {brand}: a proven platform, marketing, training and brand behind you. Express interest and book a discovery call.',
    eyebrow: 'Territory partners',
    h1: 'Run your own territory',
    lede: 'You are the operator, not the tradesperson. We help you hire skilled handymen and give you the platform to run the territory.',
    sections: [
      {
        heading: 'What you get',
        items: [
          {
            title: 'AI-powered platform',
            text: 'Pricing engine, automated quoting, call transcription and a full CRM, built and maintained for you.',
          },
          { title: 'Marketing engine', text: 'SEO, Google Ads and lead generation done centrally.' },
          {
            title: 'Training and playbooks',
            text: 'Hiring assessments, operations manuals and customer service scripts.',
          },
          {
            title: 'Brand and reputation',
            text: '£2M insurance and professional branding for instant credibility.',
          },
          { title: 'Ongoing support', text: 'Regular check-ins and performance dashboards.' },
          { title: 'Territory exclusivity', text: 'Full exclusivity within your agreed postcode areas.' },
        ],
      },
      {
        heading: 'How it starts',
        steps: [
          { title: 'Express interest', text: 'Call or message us on WhatsApp.' },
          { title: 'Discovery call', text: 'We share the financial model, answer questions and assess fit.' },
          { title: 'Territory agreement', text: 'Agree terms and secure your postcode territory.' },
          { title: 'Launch', text: 'Hiring, training and go-live.' },
        ],
      },
    ],
    faq: [
      {
        q: 'Do I need trade experience?',
        a: 'No. You are the operator, not the tradesperson. We help you hire skilled handymen through our recruitment and assessment process.',
      },
      {
        q: 'Can I run this part-time?',
        a: 'Initially yes, especially if you are moving from employment. Successful partners typically go full-time as the territory grows.',
      },
    ],
    cta: callCta('Express your interest'),
  },
  {
    path: 'app',
    title: 'The App for Tradespeople | {brand}',
    description:
      'One app for quotes, invoices and verified local jobs, built for the trade. Zero lead fees: a small commission on completed jobs only.',
    eyebrow: 'The app for tradespeople',
    h1: 'The OS for modern tradespeople',
    lede: 'One app to replace them all. Built for the trade, by the trade.',
    sections: [
      {
        heading: 'Fixes for the daily grind',
        items: [
          { title: 'Chasing payments?', text: 'Send professional invoices that get paid by card.' },
          { title: 'Empty diary?', text: 'We can send you verified local jobs when you need them.' },
          {
            title: 'Late-night admin?',
            text: 'Quotes, invoices and receipts handled in seconds on the job.',
          },
        ],
      },
      {
        heading: 'Get verified leads',
        items: [
          { title: 'Video verified', text: 'See exactly what the job is before you accept.' },
          { title: 'Zero lead fees', text: 'We take a small commission on completed jobs only.' },
          { title: 'Guaranteed payment', text: 'Customers pay through the app.' },
        ],
      },
    ],
    cta: callCta('Join the app'),
  },
];
