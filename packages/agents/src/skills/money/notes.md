# Money skill

Wakes on the clock. Of the money card kinds it resolves one, `unallocated_payment`; the others
(`payment_failed`, `payout_failed`, `anomaly`, `receipt_to_check`) still reach a person
(`MONEY_KINDS_WITH_A_PERSON` in `@handy-os/contracts`). Its tool is a rule: it runs at approve and at
auto alike, each action is recorded as a decision with its reason for Ben to review afterwards, and
the founder stops it by setting its tool to never.

## match_payment

A payment the checkout lane held unallocated on a job that another payment already paid buys nothing.
Held money leaves only as a refund, and a refund is a person's, so the skill closes the money card
and raises, in the same step, the refund card Ben signs: for that payment's amount, with the reason
`duplicate_payment`, back to that payment alone and posted from what the job holds unallocated. Past
the refund limit on the job it is the founder's, as any refund is.

It leaves the money card with Ben when:

- the payment was for a quote whose scope has changed (`needsScopeReview`): the scope needs a person;
- the job was cancelled: the Handy Guarantee gives its money back;
- the job is a night visit: its charge goes back by itself;
- nothing else paid the job: the customer may still want it booked;
- the job has had a refund, or has a refund or complaint open: Ben is already deciding its money;
- the job holds less than the card says, or the payment has no provider reference.

Refused or closed any way but refunded, the refund card puts the money card back for what is still
held, and the skill never matches that payment again.

## Never

Asks the payment provider for nothing, gives no refund, sends nothing to a customer and prices
nothing.
