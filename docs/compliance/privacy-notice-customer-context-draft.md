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

## What the wording commits us to

- **Only the job's situation and stated needs.** Never age, health, family, who someone lives with or
  any other protected characteristic (the closed signal vocabulary, `packages/contracts`).
- **Never the price, the dates on offer or the service.** The price-parity tests and the lint fence on
  the price side hold this.
- **Access and corrections.** The [desk guide](../../packages/desk/README.md) owns the evidence,
  history, receipts and correction rules used for subject access and rectification.
- **Standard presentation requests.** The desk handles these through customer-context corrections;
  this release has no dedicated blanket profiling-objection control.

## Sign-off

Signed off by: the founder (Handy Services) · Date: 6 November 2026 · Live on the notice from: first production deploy

Quote-reminder wording: signed off by the founder as written above, 7 December 2026.
