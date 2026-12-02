import type { LandingPage } from '../pages/landing';

export const VIDEO_PAGES: LandingPage[] = [
  {
    path: 'video-quote',
    title: 'Get a Quote From a Short Video | {brand}',
    description:
      'Film the job on your phone and send it to us on WhatsApp. We price it from what we see: a fixed quote with no call-out fee and no waiting in.',
    eyebrow: 'Video quote',
    h1: 'Send a short video, get a fixed price',
    lede: 'Film the job on your phone and send it on WhatsApp. We price it from what we can see.',
    sections: [
      {
        heading: 'What to film',
        steps: [
          {
            title: 'Show the whole area',
            text: 'Start wide so we can see the room or the space around the job.',
          },
          { title: 'Move in close', text: 'Show the problem up close, from more than one angle.' },
          { title: 'Say what you need', text: 'Tell us what you want done, and mention any access issues.' },
        ],
      },
      {
        heading: 'What happens next',
        steps: [
          {
            title: 'Send it on WhatsApp',
            text: 'Use the button above to open a chat with us and attach your video.',
          },
          {
            title: 'Get a fixed price',
            text: 'A fixed price in minutes: no call-out fee and no waiting in.',
          },
          {
            title: 'Book a slot',
            text: 'Book online and pay securely; photos and a receipt follow the job.',
          },
        ],
      },
    ],
    cta: {
      headline: 'Ready to send your video?',
      sub: 'Open WhatsApp and send us your video, or call {phone}.',
    },
  },
  {
    path: 'video-review',
    title: 'Send Us a Video of Your Job | {brand}',
    description:
      'Send a short video of the job on WhatsApp and our team will review it and come back with a fixed price. No call-out fee, no waiting in.',
    eyebrow: 'Video review',
    h1: 'We review your video and come back with a price',
    lede: 'Send a short video of the job on WhatsApp and our team reviews it and replies with a fixed quote.',
    sections: [
      {
        heading: 'How to get the best result',
        items: [
          { title: 'Good light', text: 'Open the curtains or switch the lights on.' },
          { title: 'Steady and slow', text: 'Move slowly so we can see the detail.' },
          { title: 'Show the problem and its surroundings' },
          { title: 'Tell us what you would like done' },
        ],
      },
      {
        heading: 'Then',
        steps: [
          { title: 'We review it', text: 'Our team looks at your video and works out the job.' },
          { title: 'You get a fixed quote', text: 'No call-out fee and no hourly surprises.' },
          { title: 'Book when it suits you', text: 'Pick a slot and pay securely online.' },
        ],
      },
    ],
    cta: { headline: 'Send your video on WhatsApp', sub: 'Or call {phone} and we will talk you through it.' },
  },
];

export default VIDEO_PAGES;
