# Privacy notice: customer context line

> **Signed off and published.** Nothing here is legal advice. The line below is printed, as written
> here, in the customer privacy notice the web app serves at `/privacy`
> ([its source](../../apps/web/src/privacy/PrivacyPage.tsx)); the quote pages and enquiry form link to it.
> The sign-off below is the founder's; no adviser's review is recorded. [The DPIA](dpia.md#5-customer-context-profiling)
> and [the processor register](processors.md) are still unreviewed drafts.

## Where it goes

In the notice's section "How we use what you tell us", beside the text on the record kept of an
enquiry.

## The wording

> We use what you tell us about this job, including calls and messages, to keep its details accurate
> and make our replies and quotes clearer. For example, you can ask for a short summary, more detail
> or an invoice. These presentation preferences do not change your price. Tell us if anything is wrong
> or if you want us to use the standard presentation. You can ask to see or correct the information
> we hold about your enquiry through your usual Handy contact.

## The wording for quote reminders

> When we send you a reminder about a quote, we write it from what you have told us about the job and how far you got on your quote page, and we choose when to send it from how urgent the job seems. We send no reminder if you tell us you are not ready, and you can ask us to stop at any time.

It goes straight after the paragraph above, in the same section. It covers the wording and timing of
the reminders only. The paragraph above is unchanged, so what it says about price is for the separate
decision on how far a price may follow a customer.

## The wording for the booking option a quote opens on

> We also use what you tell us about a job to choose the booking option your quote opens on. If the job is urgent or needed within days, that can be the fastest option, which costs more; if you are comparing prices, it can be the cheaper one where we pick the day. You can choose another before you pay.

It goes straight after the quote-reminder paragraph. It is printed only while the quote page offers three
ways to book.

## The wording for prices that follow the customer (signed off by the founder, 8 December 2026)

> Your price can also depend on a few things about you and your enquiry: whether the job is at your own home, at a property you let or manage, or at business premises; whether you have told us you are comparing prices or watching cost; and whether you have booked with us before. We learn from how our quotes are booked which price suits each of these groups, so two customers can be quoted different prices for the same work. We never use your age, health, vulnerability or distress, any other protected characteristic, how urgent the job is (other than the Priority option, which you choose) or an area's demographics to set a price. The distance we drive to your property can add a travel charge to a day you pick, the same for everyone at that distance. A quote keeps the price it was sent at. You can ask a person at Handy to look again at the price of your quote at any time, by replying to it.

It goes in the notice's section "How your price is worked out", in place of the sentence "We do not guess
what you can afford or what you might be willing to pay." (which becomes "We do not guess what you can
afford."). Prices follow the customer only while the founder has switched `quoting.customer_price` on, and
the switch is refused unless they confirm this wording is signed off (the page prints it while prices follow the customer) (HAO-611 piece 12). While prices do not follow the customer, the paragraph above, "Never the price", is still what the notice promises.

## What the wording commits us to

- **Only the job's situation and stated needs.** Never age, health, family, who someone lives with or
  any other protected characteristic (the closed signal vocabulary, `packages/contracts`).
- **Never the price, the dates on offer or the service,** while prices following the customer is off, which is
  its default. The price-parity tests and the lint fence on the price side hold this. Switched on (see the
  wording for prices that follow the customer), the price moves only by the customer's cell: whose property,
  price leaning, returning or new. `apps/api/src/views/customer-price.test.ts` and
  `packages/domain/src/customer-price.test.ts` hold what a factor may do.
- **Access and corrections.** The [desk guide](../../packages/desk/README.md) owns the evidence,
  history, receipts and correction rules used for subject access and rectification.
- **Standard presentation requests.** The desk handles these through customer-context corrections;
  this release has no dedicated blanket profiling-objection control.

## Sign-off

Signed off by: the founder (Handy Services) · Date: 6 November 2026 · Live on the notice from: first production deploy

Quote-reminder wording: signed off by the founder as written above, 7 December 2026.
Prices-follow-the-customer wording: signed off by the founder as written above, 8 December 2026.
Booking-option wording: approved with the change that introduced it, 10 December 2026.
