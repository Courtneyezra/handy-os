import type { LandingPage } from '../pages/landing';

export const cancellationPolicy: LandingPage = {
  path: 'cancellation-policy',
  title: 'Cancellation & Deposit Policy | {brand}',
  description:
    'Your deposit reserves a contractor’s day. Cancel with notice and it costs you nothing; cancel last-minute and it never costs more than your deposit.',
  eyebrow: 'Fair and transparent',
  h1: 'Cancellation and deposit policy',
  lede: 'Your deposit reserves a contractor’s day. Give us notice and it costs you nothing. Cancel last-minute and it covers the day we can no longer fill, never a penny more.',
  sections: [
    {
      heading: 'The three rules',
      items: [
        {
          title: 'Cancel 48+ hours ahead: full deposit back',
          text: 'Give us at least 48 hours’ notice before your booked day and we can re-fill the slot.',
        },
        {
          title: 'Cancel within 48 hours: £75 fee from your deposit',
          text: 'This close to the day we can’t re-fill the slot, so a contractor loses a planned day. A flat fee applies.',
        },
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
      heading: 'The £75 late-cancellation fee',
      paragraphs: [
        'Inside 48 hours we can no longer give that slot to another customer, so a contractor is left with a hole in their day. The flat £75 covers that lost day and the admin of unwinding the booking. It is the same whether your job was £150 or £2,000, because a lost day costs the same either way.',
        'The fee comes out of your deposit and we refund the rest. It is capped at your deposit: if your deposit is smaller than £75, we keep the deposit and never ask you for more.',
        'Your deposit is 30% of the quoted total. For example: a £150 job has a £45 deposit, so £45 is kept and nothing is returned; a £310 job has a £93 deposit, £75 is kept and £18 returned; a £1,000 job has a £300 deposit, £75 is kept and £225 returned; a £2,000 job has a £600 deposit, £75 is kept and £525 returned. These examples come before any materials, below.',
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
        'As with the fee, materials are only ever deducted from your deposit. The deposit is the most you can lose, and we never invoice a shortfall.',
      ],
    },
  ],
  faq: [
    {
      q: 'How do I cancel or reschedule?',
      a: 'Message us on WhatsApp or call, the sooner the better. Rescheduling to a new date is free up to 24 hours before your booked day; we move your deposit to the new booking. Inside 24 hours a £15 reschedule fee applies.',
    },
    {
      q: 'What counts as 48 hours’ notice?',
      a: 'We measure from the start of your booked day. Cancel more than 48 hours before it and your deposit comes back in full. Inside 48 hours the flat £75 fee applies, because the slot can no longer be filled.',
    },
    {
      q: 'Why a flat fee instead of a percentage?',
      a: 'A lost day costs us the same whether your job was small or large, so a percentage would be unfair both ways. A flat £75 is honest and predictable, and on smaller jobs it is capped at your deposit, so you never owe more than you paid.',
    },
    {
      q: 'What if you’ve already bought materials for my job?',
      a: 'We return or cancel everything we can, so you are not charged for it. Only genuinely non-returnable items (special-order parts, cut timber, mixed paint) are deducted, at cost, with receipts, and those items are then yours to keep.',
    },
    {
      q: 'Could I ever owe more than my deposit?',
      a: 'No. Your deposit is the most you can lose. If a fee or non-returnable materials come to more than the deposit, we absorb the difference. We will never send you a bill after you have cancelled.',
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

export default cancellationPolicy;
