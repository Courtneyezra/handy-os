import type { LandingPage } from '../pages/landing';

export const cancellationPolicy: LandingPage = {
  path: 'cancellation-policy',
  title: 'Cancellation & Deposit Policy | {brand}',
  description:
    'Your deposit reserves a contractor’s day. Here is what happens to it if you cancel or move your booking, and why it never costs more than your deposit.',
  eyebrow: 'Fair and transparent',
  h1: 'Cancellation and deposit policy',
  lede: 'Your deposit reserves a contractor’s day. Here is what happens to it if plans change. It never costs you more than your deposit.',
  sections: [
    {
      heading: 'What happens to your deposit',
      items: [
        {
          title: 'If we cancel: full refund and priority rebook',
          text: 'If we ever need to cancel or can’t attend, you are never out of pocket.',
        },
      ],
      paragraphs: [
        'Need a different day? Rescheduling is free up to 24 hours before your booked day; we move your deposit to the new date. Inside 24 hours a £15 reschedule fee applies.',
      ],
    },
    {
      heading: 'If we’ve already ordered materials',
      lead: 'Once your booking is confirmed we may order materials for your job. If you cancel, here is exactly what happens.',
      items: [
        {
          title: 'We cancel or return everything we can',
          text: 'Stock items and cancellable trade orders go straight back, and you are not charged for those.',
        },
        {
          title: 'Only non-returnable items are charged, at cost',
          text: 'Special-order parts, cut-to-size timber, colour-mixed paint or anything already dispatched can’t go back. We deduct just those, at what we paid, and show you the receipts.',
        },
        {
          title: 'What you pay for is yours to keep',
          text: 'If you have covered the cost of a non-returnable item, it is yours: we will drop it off or you are welcome to collect it.',
        },
      ],
      paragraphs: [
        'Materials are only ever deducted from your deposit. The deposit is the most you can lose, and we never invoice a shortfall.',
      ],
    },
  ],
  faq: [
    {
      q: 'How do I cancel or reschedule?',
      a: 'Message us on WhatsApp or call, the sooner the better. Rescheduling to a new date is free up to 24 hours before your booked day; we move your deposit to the new booking. Inside 24 hours a £15 reschedule fee applies.',
    },
    {
      q: 'What counts as notice?',
      a: 'We measure from the start of your booked day. The number of hours that stay free is in the terms at the top of this page.',
    },
    {
      q: 'What if you’ve already bought materials for my job?',
      a: 'We return or cancel everything we can, so you are not charged for it. Only genuinely non-returnable items (special-order parts, cut timber, mixed paint) are deducted, at cost, with receipts, and those items are then yours to keep.',
    },
    {
      q: 'Could I ever owe more than my deposit?',
      a: 'No. Your deposit is the most you can lose. If a kept part of the deposit or non-returnable materials come to more than the deposit, we absorb the difference. We will never send you a bill after you have cancelled.',
    },
    {
      q: 'What if you can’t do the work?',
      a: 'If we cancel or can’t attend for any reason, you get a full refund and priority rebooking at a time that suits you. No fee, no exceptions.',
    },
    {
      q: 'How long do refunds take?',
      a: 'Refunds go back to your original payment method and usually clear within 5 to 10 working days, depending on your bank.',
    },
  ],
  cta: {
    headline: 'Need to move or cancel a booking?',
    sub: 'Message us on WhatsApp or call, the sooner the better.',
  },
};
