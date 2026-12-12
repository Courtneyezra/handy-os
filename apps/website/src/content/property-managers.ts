/**
 * The landlord offer page: the monthly plan, the founding offer and the work letting agents send. Its
 * figures are the plan's own, read from the contracts, and nothing on it has a clock. It offers no gas
 * safety checks and no gas work, which Handy does not do.
 */
import { FOUNDING_OFFER, LANDLORD_PLAN, joinPricePence } from '@handy-os/contracts';
import { BRAND_FACTS } from '../facts';
import type { OfferContent } from '../landing/config';

const pounds = (pence: number) => `£${pence / 100}`;
const fee = pounds(LANDLORD_PLAN.monthlyFeePence);
const roomFee = pounds(LANDLORD_PLAN.roomFeePence);
const { minimumMonths, coolingOffDays, spendingLimitPence, emergencyLimitPence } = LANDLORD_PLAN;
const foundingHeading = `The first ${FOUNDING_OFFER.homes} homes get their first month free`;
const minimum = `At least ${minimumMonths} months`;
const coolingOff = `${coolingOffDays} days to change your mind`;

export const landlordOffer: { path: string; title: string; description: string; content: OfferContent } = {
  path: 'landlords',
  title: 'Landlord Maintenance Plan in Nottingham & Derby | {brand}',
  description: `A monthly plan for landlords in Nottingham and Derby: ${fee} a home, with ${roomFee} more for each further let room in a house let room by room. Your tenants message us, you see a fixed price first and say yes. The first ${FOUNDING_OFFER.homes} homes get their first month free.`,
  content: {
    eyebrow: 'Handy Landlord Plan',
    h1: 'Your tenants message us. You just say yes.',
    lede: `Tenants report repairs to us at any hour, you see a fixed price first, and every home has a record of what was done.`,
    price: {
      figure: fee,
      per: 'a month for each home',
      note: `VAT included. A house let room by room pays ${roomFee} more for each let room after the first. A home keeps the price it joined at.`,
    },
    founding: {
      line: `${foundingHeading}.`,
      heading: foundingHeading,
      paragraphs: [
        `Join the plan and your first month is free for each of the first ${FOUNDING_OFFER.homes} homes. We count the homes that have joined, so the number left on the form is the true one. A free home’s first visit is booked once its first month is paid. When ${FOUNDING_OFFER.homes} homes have joined, it is over.`,
        `You still have ${coolingOffDays} days to change your mind, and the plan lasts at least ${minimumMonths} months.`,
      ],
    },
    trust: [BRAND_FACTS.insuredShort, BRAND_FACTS.vetting, minimum, coolingOff],
    // One invented repair, played on a lock screen. It names no price and promises no speed: the
    // fix shows no clock.
    story: {
      eyebrow: 'The problem',
      heading: 'Every repair makes you the go-between.',
      lead: 'Your tenant messages you. You message a tradesperson. They message you back, and round it goes. Here is one leaking tap, the usual way and with us.',
      people: {
        tenant: { name: 'Your tenant', toName: 'your tenant' },
        you: { name: 'You', toName: 'you' },
        trade: { name: 'Tradesperson', toName: 'the tradesperson' },
      },
      days: {
        Mon: { ios: 'Monday 1 June', android: 'Mon, 1 June' },
        Tue: { ios: 'Tuesday 2 June', android: 'Tue, 2 June' },
        Wed: { ios: 'Wednesday 3 June', android: 'Wed, 3 June' },
        Thu: { ios: 'Thursday 4 June', android: 'Thu, 4 June' },
        Fri: { ios: 'Friday 5 June', android: 'Fri, 5 June' },
        Sat: { ios: 'Saturday 6 June', android: 'Sat, 6 June' },
      },
      usual: {
        heading: 'The usual way, message by message',
        over: 'Every message went through you.',
        messages: [
          {
            from: 'tenant',
            to: 'you',
            day: 'Mon',
            time: '07:12',
            text: 'The kitchen tap is leaking and it won’t turn off.',
            caption: 'Your tenant tells you.',
          },
          { from: 'you', to: 'tenant', day: 'Mon', time: '07:40', text: 'Oh no. Can you send me a photo?' },
          {
            from: 'tenant',
            to: 'you',
            day: 'Mon',
            time: '12:05',
            text: 'Here. It’s getting worse.',
            photo: 'The leaking tap, as the tenant photographed it',
          },
          {
            from: 'you',
            to: 'trade',
            day: 'Mon',
            time: '12:30',
            text: 'Hi, could you look at a leaking kitchen tap?',
            caption: 'You find a tradesperson.',
          },
          {
            from: 'you',
            to: 'trade',
            day: 'Tue',
            time: '09:02',
            text: 'Hi again, any chance this week?',
            caption: 'No reply. You chase.',
          },
          {
            from: 'trade',
            to: 'you',
            day: 'Tue',
            time: '18:45',
            text: 'Thursday morning. Who’s letting me in?',
          },
          {
            from: 'you',
            to: 'tenant',
            day: 'Tue',
            time: '18:50',
            text: 'Are you in on Thursday morning?',
            caption: 'You sort out access.',
          },
          { from: 'tenant', to: 'you', day: 'Wed', time: '08:15', text: 'I’m at work. Can it be Friday?' },
          { from: 'you', to: 'trade', day: 'Wed', time: '08:20', text: 'Could you do Friday instead?' },
          {
            from: 'trade',
            to: 'you',
            day: 'Wed',
            time: '21:10',
            text: 'Friday 2pm. Quote attached.',
            caption: 'You approve the quote.',
          },
          { from: 'you', to: 'trade', day: 'Wed', time: '21:30', text: 'OK, go ahead.' },
          { from: 'you', to: 'tenant', day: 'Wed', time: '21:32', text: 'Friday 2pm, they’re coming.' },
          {
            from: 'tenant',
            to: 'you',
            day: 'Fri',
            time: '15:05',
            text: 'Nobody’s come??',
            caption: 'Nobody came. You chase again.',
          },
          { from: 'you', to: 'trade', day: 'Fri', time: '15:07', text: 'Are you on your way?' },
          {
            from: 'trade',
            to: 'you',
            day: 'Sat',
            time: '10:00',
            text: 'Fixed. Invoice attached.',
            caption: 'Then the invoice lands on you.',
          },
          { from: 'you', to: 'tenant', day: 'Sat', time: '10:05', text: 'Is it all working now?' },
        ],
      },
      handy: {
        heading: 'With the Handy Landlord Plan',
        turn: { caption: 'Then Handy steps in.', quiet: 'Your phone stays quiet.' },
        plan: { before: 'With the', name: 'Handy Landlord Plan' },
        name: 'Handy',
        priceText: 'Your tenant has reported a leaking kitchen tap. Here is the price, before any work.',
        price: { job: 'Replace the kitchen tap', label: 'A fixed price', yes: 'Yes, go ahead', no: 'No' },
        yesSaid: '✓ You said yes',
        yesSaidLong: '✓ You said yes to the fixed price',
        doneText: 'Done. We arranged the visit with your tenant.',
        doneAlt: 'A new kitchen tap fitted',
        kept: 'Photos and what it cost are on the home’s record',
        captions: [
          'Your tenant tells us, any hour, with a photo.',
          'We send you a fixed price before any work.',
          'You tap yes. That is your part.',
          'We book our handyman and arrange access with your tenant.',
          'Done, and kept on the home’s record.',
        ],
        part: {
          heading: 'Your part',
          items: [
            'You see the price before any work',
            'You tap yes, once',
            'It is done, and on the home’s record',
          ],
        },
      },
      tapPhoto: 'The leaking tap, as the tenant photographed it',
      count: { messages: 'messages through you', tap: 'tap from you', taps: 'taps from you' },
      tiles: {
        messages: { figure: '16', label: 'messages through you, Monday to Saturday, the usual way' },
        tap: { figure: '1', label: 'tap from you, with the Handy Landlord Plan' },
      },
      note: 'An invented example. Each repair has its own price, which you see before the work. You tap yes, or it is booked within the limit you set.',
      weekKey: 'Sent or received after 8pm',
      phoneLabel: 'Your phone',
      controls: { watch: 'Watch one repair', replay: 'Replay', soundOn: 'Sound on', soundOff: 'Sound off' },
    },
    demo: {
      heading: 'See a repair from start to finish',
      lead: 'One example. Your tenant reports it, you tap yes, and the home’s record keeps what was done.',
      steps: [
        { title: 'Your tenant messages us', text: 'At any hour. We ask what we need, with photos.' },
        { title: 'You see a fixed price', text: 'Before any work. Tap yes, or say no.' },
        {
          title: 'We do the work and keep the record',
          text: 'We arrange access with your tenant. Photos and what it cost go on the home’s record.',
        },
      ],
      // The repair is invented, and it names no price: a repair's price is its own.
      thread: {
        label: 'An example repair',
        note: 'An invented example. Each repair has its own price, which you see before the work.',
        messages: [
          {
            from: 'tenant',
            who: 'Your tenant, to us',
            text: 'The kitchen tap is leaking and it will not turn off.',
            photo: 'The tap, as the tenant photographed it',
          },
          {
            from: 'handy',
            who: 'Us, to you',
            text: 'Your tenant has reported a leaking kitchen tap. Here is the price, before any work.',
            price: { job: 'Replace the kitchen tap', label: 'A fixed price', yes: 'Yes, go ahead', no: 'No' },
          },
          { from: 'landlord', who: 'You', text: 'Yes, go ahead' },
          {
            from: 'handy',
            who: 'Us, to you',
            text: 'Done. We arranged the visit with your tenant.',
            photo: 'A new kitchen tap fitted, with the handyman wiping it clean',
            kept: 'Photos and what it cost are on the home’s record',
          },
        ],
      },
    },
    gets: {
      heading: `What you get for ${fee} a month`,
      lead: 'For each home, VAT included.',
      items: [
        { title: 'Tenants message us, any hour', text: 'You see each price before the work.' },
        { title: 'Two planned visits a year', text: 'Each with up to one hour of small fixes.' },
        {
          title: 'A record of the home',
          text: 'Visit reports, photos, papers, repairs and what they cost.',
        },
        {
          title: 'Spending limits you set',
          text: `At or under your limit we book the repair, take the deposit from your saved card and tell you. It starts at ${pounds(spendingLimitPence)}, or ${pounds(emergencyLimitPence)} in an emergency, and you can set either to £0.`,
        },
      ],
    },
    facts: {
      heading: 'Why the chasing is worth handing over',
      tiles: [
        {
          figure: '68%',
          text: 'Of renters in agent-managed homes who reported an emergency repair, 68% waited more than 24 hours for a reply (Citizens Advice, 3 June 2026).',
        },
        {
          figure: '46%',
          text: 'Of renters who complained about a repair, 46% were unhappy with the answer (English Housing Survey 2024–25).',
        },
      ],
      news: 'The government plans to extend Awaab’s Law to private rentals, and names 2027 as the earliest start.',
    },
    steps: {
      heading: 'How it works',
      steps: [
        { title: 'Tell us who you are', text: 'A two-minute form. Confirm on WhatsApp and carry on here.' },
        {
          title: 'Add your homes and tenants',
          text: 'A few slides, one home at a time. We welcome each tenant for you.',
        },
        { title: 'Save your card', text: 'Choose your homes, agree the terms and start the plan.' },
      ],
    },
    who: { heading: 'Who does the work', lines: [BRAND_FACTS.insuredShort, BRAND_FACTS.vetting] },
    work: {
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
    agents: {
      heading: 'Letting agents and block managers',
      text: `Send us the work order. We contact the tenant and book the slot, and photos and the invoice follow the job. If you manage homes for their owners, you can join the plan without the planned visits for ${pounds(joinPricePence(false))} a home, ${pounds(LANDLORD_PLAN.visitsPence)} less, as you inspect them yourself.`,
    },
    before: {
      heading: 'Before you join',
      items: [
        {
          title: 'Repairs have their own price',
          text: 'The monthly fee does not pay for them. It is not insurance.',
        },
        {
          title: minimum,
          text: `For your first ${minimumMonths} months you ask us to price each repair first. You can say no to any price.`,
        },
        { title: coolingOff, text: 'Cancel and we pay back every monthly fee.' },
        { title: 'No gas work', text: 'Use a Gas Safe registered engineer for gas and boilers.' },
        {
          title: 'Night visits only make safe',
          text: 'When there is danger now and a handyman is on call, they make the home safe and anything more is booked in working hours. No other arrival time is promised, and never for a gas smell.',
        },
      ],
    },
    faq: {
      heading: 'Questions',
      items: [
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
        { q: 'Do you do gas safety checks?', a: 'No. We do no gas work.' },
      ],
    },
    cta: {
      headline: `One plan for each home, ${fee} a month.`,
      sub: 'Tell us about your homes, confirm on WhatsApp and carry on here.',
      join: 'Join the plan',
      signIn: 'Sign in to the app',
    },
  },
};
