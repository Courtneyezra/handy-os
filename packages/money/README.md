# @handy-os/money

The one ledger, and the money rules around it: VAT, the deposit, the Construction Industry Scheme,
what a handyman is paid, and every document he needs.

Checkout admission also respects customer erasure: see the
[compliance rules](../compliance/README.md#rules-and-what-proves-them) for the shared lock, refusal
conditions and regression evidence.

## The working assumption

Set 6 Oct 2026, **pending a UK tax adviser's confirmation**. Everything here is built on it.

- **Handy sells the job as principal.** The customer buys from Handy, pays Handy, and is invoiced by
  Handy. VAT, once Handy is registered, is on the whole price.
- **The VAT Flat Rate Scheme is a bridge**, not a destination: Handy must leave it as it grows. It is
  therefore a setting of the business, with its percentage, and never a number in code.
- **Each handyman is a self-employed subcontractor** whose turnover is only his pay. Handy produces
  all his paperwork, so he raises no invoice and does near-zero admin.
- **The contractor agreement gives him the right to send a vetted substitute or bring a helper**, whom
  he pays himself.

This is a working assumption, not advice. The items an adviser still has to confirm are listed under
[Awaiting the adviser](#awaiting-the-adviser); each is isolated so that a different answer is a small
change.

## What is here

| File                                              | What it holds                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ledger.ts`                                       | **The one ledger.** `postEntry` is the only way money moves; `accountBalance` and `trialBalance` read it                                                                                                                                                                           |
| `pence.ts`                                        | Whole pence only, and the one rounding rule (nearest penny, a half going up)                                                                                                                                                                                                       |
| `vat.ts`                                          | VAT on a line, on a set of lines, inside a part payment, and what is owed to HMRC under each scheme                                                                                                                                                                                |
| `payment-terms.ts`                                | The deposit rule and the pay-in-full discount                                                                                                                                                                                                                                      |
| `cis.ts`                                          | Which work is a construction operation, the per-job flag, and the deduction                                                                                                                                                                                                        |
| `payout-rules.ts`                                 | What a handyman is paid, and whether his payout is due                                                                                                                                                                                                                             |
| `visit-payouts.ts`                                | A finished home visit's pay: `approveVisitPayout`, on the same payouts as a job's                                                                                                                                                                                                  |
| `landlord-plan.ts`                                | The landlord plan's fee: joining, the saved card, each month's charge and its retries, limits and leaving                                                                                                                                                                          |
| `settings.ts`                                     | VAT registration, the scheme and the Flat Rate percentage, read from the business record and its settings                                                                                                                                                                          |
| `invoices.ts`                                     | `issueInvoice` from accepted lines; `recordCustomerPayment`, which is the tax point                                                                                                                                                                                                |
| `contractors.ts`, `agreement.ts`                  | A handyman's tax standing, his acceptance of the contractor agreement, his self-billing agreement                                                                                                                                                                                  |
| `payouts.ts`                                      | `approvePayout` at payout approval; `markPayoutPaid`, `markPayoutSending`, `markPayoutFailed`                                                                                                                                                                                      |
| `cis-verification.ts`                             | The verification record: HMRC's answer each time a handyman was verified. No payout without one                                                                                                                                                                                    |
| `payout-recipients.ts`                            | The handyman as the bank knows him: a counterparty reference, never an account number                                                                                                                                                                                              |
| `payout-run.ts`                                   | The weekly payout run: approved payouts to the bank, each confirmed transfer posted, the run reconciled to the ledger; the schedule                                                                                                                                                |
| `cis-statements.ts`                               | Issuing the monthly payment and deduction statement, due by the 19th; the monthly return's figures as an export                                                                                                                                                                    |
| `bank/provider.ts`, `bank/recorded.ts`            | The bank side of the `sendPayout` seam, its configuration, and the recorded fake that plays a bank in tests                                                                                                                                                                        |
| `documents.ts`, `threshold-watch.ts`, `render.ts` | His documents as data, and as the words he reads                                                                                                                                                                                                                                   |
| `statements.ts`                                   | The same documents, loaded from the database for one handyman                                                                                                                                                                                                                      |
| `checkout.ts`                                     | Book-and-pay: `openCheckout`, `settleCheckout` (the invoice, the payment and the tax point at once), the closes, and money held unallocated                                                                                                                                        |
| `balance.ts`, `balance-view.ts`                   | The balance as a view of that one invoice: present it, remind, take the payment, approve the payout and record the job on the property                                                                                                                                             |
| `invoice-delivery.ts`                             | Which channel carries the invoice and its reminders after a stop (rulings 213, 214 and 227)                                                                                                                                                                                        |
| `invoice-pdf.ts`                                  | The branded balance invoice as a PDF, with the VAT itemised. No browser                                                                                                                                                                                                            |
| `document-store.ts`                               | Where a document's bytes are kept, its in-memory fake, and the invoice PDF's link token                                                                                                                                                                                            |
| `object-store.ts`                                 | The S3-compatible file store for job files and invoice PDFs, its in-memory fake, and signed upload and read links                                                                                                                                                                  |
| `quote-lines.ts`                                  | A quote's lines as money sees them: the one place the job and Construction Industry Scheme vocabularies meet                                                                                                                                                                       |
| `provider.ts`                                     | The payment-provider seam, its signed fake webhook, and its in-memory fake                                                                                                                                                                                                         |
| `stripe.ts`                                       | Live Stripe card Checkout for deposits, single-payment links for balances, wallet payments (a card-only PaymentIntent the quote page confirms), verified webhooks (a declined card attempt on a booking is read as `payment.declined`, which moves nothing) and job-scoped refunds |
| `refund.ts`                                       | `refundCustomer`: a refund the provider has confirmed, posted as one adjustment; `assertRefundable` refuses more than the job received; `paidAndNotRefunded`: what the provider took for a job, less refunds, with no welcome gift                                                 |
| `payout-reversal.ts`                              | `reversePayout`: a person undoes a paid payout with a reason, as the mirror of its entries                                                                                                                                                                                         |
| `anomalies.ts`                                    | `checkJobMoney`: the anomaly breaks over a job's money, raised on Ben's queue                                                                                                                                                                                                      |

## The rules

**Money is whole pence.** No amount is ever a float. `pence()` refuses one, the database columns are
integers, and every division goes through `pence.ts`.

**A line's amount is what the customer pays for it, VAT included**, and the line records its VAT
rate (standard 20%, reduced 5%, zero) from the start. While the business is unregistered no VAT is
charged; registering changes what is charged and not what a line is. This package prices nothing: it
is handed the lines of the accepted quote (the one price writer is `packages/quoting`).

**The tax point is the day each payment is received**, the deposit first. `recordCustomerPayment`
puts the invoice's VAT across its payments in proportion, so the parts add up to the whole, posts
what is owed to HMRC for that payment, and takes the rest to income at the same moment.

**What is owed to HMRC depends on the scheme.** On standard accounting it is the VAT at the lines'
rates. On the Flat Rate Scheme it is the flat percentage of the whole VAT-inclusive payment; the
customer's paperwork still shows VAT at the lines' rates.

**The deposit** is all of the materials plus the business's share of the labour (30% until it sets
`pricing.deposit_percent`), rounded to the pound. **Paying in full** at acceptance takes the
business's discount off (3% until it sets `pricing.pay_in_full_discount_percent`), spread over every
line so each keeps its own VAT rate. `loadPaymentTerms` is the one place the terms are read; a
checkout opened without terms takes them from there and keeps them (`checkout.test.ts`).
Quote-specific terms may remove an infeasible discount before issue; the
[quoting guide](../quoting/README.md#final-contribution-floor) owns that contribution check
and the recorded terms used by customer preview and checkout.

**The Construction Industry Scheme is applied per job.** A job with any construction operation in it
is wholly within the scheme; a job with none is wholly outside. The flag is derived from the line
categories when the invoice is issued. On a job within the scheme the deduction is taken from the
handyman's **labour only, never his materials**: 20% if he is registered, 30% if he is unverified,
nothing if he has gross payment status. The database holds the same line (`payouts_deduction_check`).

**Payout approval is separate from dual job completion.** See [the balance invoice](#the-balance-invoice)
for payout approval and manual payment requirements.

**No payout without a verification record** (PRD requirement 24). HMRC is asked about every handyman
before his first payment and its answer is kept in `cis_verifications`: his status, the rate it sets,
the verification number and the date. A handyman HMRC could not match is `unverified` at 30%, with a
verification number of his own; that is still a verification. `approvePayout` refuses a handyman with
none, whatever the job, and the weekly run leaves him out. A tax profile set with a verification
number on it records the verification, so the two never disagree. Proved by
`payout-run.test.ts` ("no payout without a verification record") and the V1 journey
`weekly-payout-run-reconciles-to-ledger`.

**A handyman released from a job is paid nothing for it, unless he started it.** Pay is worked for the
handyman who holds the job at payout approval; `approvePayout` refuses one who never held it or was taken
off it (`NotAssignedError`). So when the desk moves a booked job to another handyman, the first one's pay
for it is released with the assignment, and no entry is posted: no penalty, whether the business moved it
or he gave notice. Proved by `apps/api/src/job-move.test.ts`.

The one exception is a handyman who recorded on my way or arrived and then left (his tap is on the record,
and his newest agreed row is read by `leftJobRows`). Ben sets a part for him at the job's sign-off, from
£0 up to that row: `approvePayout` takes it only with `leftJob` (Ben's approval right, `approvals.decide`),
never for the handyman who holds the job, never with materials, and once per handyman per job. A part of
£0 is Ben's decision to pay nothing (`waiveLeftJobPart`, the `assignment.part_waived` event) and makes no
payable. A part is an ordinary payout of its own, shown on the job's money view (`leftJob`), kept in Owed
money until settled, and settled by Ben's recorded transfer against its `payoutId` (`recordManualPayout`).
Nothing is worked out from his hours. Proved by the T11 tests in `apps/api/src/agreed-pay.test.ts` and
`apps/api/src/picks-journeys.test.ts`.

**Labour and materials are separated per line** before anything is withheld: `payoutLines` splits
the accepted lines, so a labour figure never carries materials inside it. Proved by
`payout-lines.test.ts`.

**The weekly run** (PRD requirement 25) pays every approved payout through the bank behind the one
`sendPayout` seam, every Friday at 07:00 UTC (`PAYOUT_RUN_WEEKDAY`). Startup and the desk include
today's run while its scheduled time is still ahead; completed runs schedule the following week.
Proved by `apps/worker/src/payout-run.test.ts`, `apps/api/src/job-money.test.ts`, and
`payout-run.test.ts` ("the schedule").
It pays only what Ben approved, for the payout's own net figure, to the counterparty the bank holds
for him. Each confirmed transfer is posted by `markPayoutPaid` from his payable to `bank`, and the
run then reconciles: for each transfer the bank made, the ledger must hold one payment of the same
pence; the run row records what was sent against what was posted, and a mismatch puts the payout on
Ben's queue (`payout_failed`, `unreconciled`) and marks the run `unreconciled`. A bank refusal leaves
the payout owed, on Ben's queue with the bank's word for it, and the next run asks again under a new
attempt key; an answer that never came leaves it in flight and the next run asks again under the
same key, so the bank answers the same. Successful settlement, including a manual transfer after refusal, clears the payment-failure
exception at `markPayoutPaid`; an `unreconciled` exception stays open for a person to resolve.
Proved by `payout-run.test.ts` ("clears a bank refusal after manual settlement and preserves
reconciliation exceptions on retries"). An open payout exception keeps its row, raised time and assignment while its reason and context
follow the latest bank outcome, including refusal to unknown and unknown to refusal. Each refresh
records `exception.context_changed` in the same transaction. Proved by
`payout-run.test.ts` ("refreshes the same payout exception across refusal and unknown outcomes").
Nothing is reversed without a person. Proved by
`payout-run.test.ts` and the V1 journeys `weekly-payout-run-reconciles-to-ledger` and
`deduction-statement-issued` (played by `apps/api/src/v1-journeys.test.ts` with the recorded bank).

**A paid payout is reversed only by a person, from the ops console** (PRD requirement 25 and section 6
requirement 26; WP9). `reversePayout` (`payout-reversal.ts`) refuses any actor that is not a party,
a payout that is not paid, and a reason off `PAYOUT_REVERSAL_REASONS`. It posts one
`contractor_payout_reversed` entry through `postEntry` that mirrors the payout's due and paid
entries, so every account the payout touched is back where it stood; the payout says `reversed`,
cannot be paid again, and its paid date is cleared so the next issuance corrects the month's
deduction statement. A second reversal posts nothing. It asks no bank for money back: the bank API is
an open question (PRD section 11). Proved by `payout-reversal.test.ts` and
`apps/api/src/ops/money.test.ts`.

**Anomaly breaks** (`anomalies.ts`, `checkJobMoney`) put an `anomaly` card on Ben's queue when a
refund is posted on a job whose handyman has been paid (`refund_after_payout`), or a payout is paid
above what the customer has paid net of refunds (`payout_exceeds_receipts`). Sign-off that approves the live agreed pay row while the job's current version works out differently raises `pay_differs_from_agreed`; the payout still stands at the row. Checked by
`refundCustomer` and `markPayoutPaid`; open cards retain their identity and raised time while their
figures refresh through `exception.context_changed`. Nothing is reversed on its own. Proved by
`payout-reversal.test.ts` ("anomaly breaks").

**The deduction statement is issued within 14 days of the tax month.** The first run after the 5th
issues each handyman paid under the scheme in the month his payment and deduction statement, due by
the 19th, kept as issued with its words (`cis_statements`); he reads it under Statements in his app.
Changed payments for an issued month produce a corrected version at the next issuance or weekly
run, including a reversal that removes its sole payment. Unchanged payment figures require no new
statement or document facts (`payout-run.test.ts`, `payout-reversal.test.ts`). Original rows and text remain as issued; the highest version is current and earlier
versions are labelled superseded in Statements. This correction policy needs the tax adviser's
confirmation before payouts go live. Proved by `apps/api/src/cis-corrections.test.ts` (late manual
and recovered bank payments) and `apps/web/src/screens/HandymanStatements.test.tsx`.
The monthly return's figures (CIS300) are an export from the same payouts; nothing is filed. Proved
by `payout-run.test.ts` ("the deduction statement") and the V1 journey `deduction-statement-issued`.

**A VAT-registered handyman** is self-billed (with a self-billing agreement in force, started on a
date and reviewed yearly). On a job within the scheme the construction reverse charge applies: he
charges no VAT and Handy accounts for it. On a job outside it he charges VAT, which Handy reclaims on
standard accounting and bears as a cost on the Flat Rate Scheme. While Handy itself is unregistered
it cannot self-bill, and his statement tells him to raise his own VAT invoice.

**His documents are built from the payout rows**, whose tax facts, VAT rate, and both sides' names,
addresses and references (his UTR, VAT number and verification reference; Handy's VAT number and
employer reference) are fixed on the day each payout is approved, so a document produced again says
what it said the first time:

- the **per-job statement** at payout approval, or its **self-billed invoice** variant with the required wording;
- the **monthly payment and deduction statement** for each tax month (the 6th to the 5th). It must
  show Handy's employer reference, his UTR and, where 30% was taken, his verification number, so a
  payout on a job within the scheme is not approved without them (nor a self-billed one without both
  VAT numbers): what is fixed on a payout cannot be filled in later;
- the **year summary** for each tax year (6 April to 5 April);
- the **threshold watch**: his rolling twelve months of pay from Handy against the £90,000 VAT
  threshold and the Making Tax Digital thresholds. Handy sees only its own payments, so every
  warning says "add your other work".

**A finished home visit pays a fixed sum.** The handyman who finishes it is owed £60
(`HOME_VISIT_PAY_PENCE` in `@handy-os/domain`) for the visit and its hour of small fixes together,
fixed on the visit as he finishes it, so a later change of the figure moves no pay already earned.
A payout is for a job or for a visit, never both. Ben approves a visit's payout from **Owed money**;
the weekly run, a recorded bank transfer, reversal and his statements then treat it as a job's. It
waits for no customer invoice, repays no materials, and is within the Construction Industry Scheme,
so it needs the business's CIS employer reference as any scheme payment does. Proved by
`src/visit-payouts.test.ts` and `apps/api/src/home-visits.test.ts`.

**A landlord on the plan pays £30 a month for each home, and £5 more for each let room after the first in a house let room by room** (`LANDLORD_PLAN` in
`@handy-os/contracts`; the plan counts homes and rooms let, never tenants, and tenants never pay), by a card saved on the provider's own page. Joining is closed until the
agreement's wording is approved (`LANDLORD_AGREEMENT.approvedOn`; version 4 awaits it). Each home keeps the
price it joined at, recorded in `landlord_plan_homes.joined_pence` (homes put on before it keep £30), and a
month charges the sum of those prices through `homeMonthlyPence`, which adds the room fee the home joined under (`joined_room_fee_pence`; none for homes already on the plan) for each let room after
the first: the home's `properties.let_rooms` as the landlord states it or Ben corrects it, read when the month is raised (none recorded counts as one room), so a changed count moves only the months raised after it, and each charge keeps every home's price in `landlord_charges.home_pence`. A property manager may instead take the plan without visits (`landlord_plans.visits` false, `joinPricePence`): its homes join at £10 less (`LANDLORD_PLAN.visitsPence`) and `planHomeVisits` plans none for them; anyone else asking for it is refused `managers_only`. The first month is one charge for
the homes outside the founding offer: the first 50 homes to join (`FOUNDING_OFFER`) have it free, each home
counted once and never given it twice, held in `landlord_plan_homes.free_month`. A try at joining that is
closed, or left for three days with no card page open, gives its homes back, and a left one can no longer take a card. When every
home is free there is no first charge: saving the card starts the plan, and the first £30 is taken a month
later. Each later month is one charge for the
homes on the plan as it begins, one row for each plan and month, so no home is charged twice; the
provider also answers a repeated charge for the same row with the first. A declined card is tried
again three and seven days after the first refusal, then goes to Ben, and no later month is raised
until it is paid. Months that passed meanwhile are then raised and charged, the oldest first, one on each
pass of the clock, each for the homes it had (a month with none is passed over), and for a plan that was
left, up to the day it ended, the saved card kept until they are paid. The plan page names them beside
the month that failed. A paid month is one `plan_fee` entry, its tax point the day the money arrived.
Cancelling within 14 days pays every month back; otherwise the plan ends with its first twelve months,
or after them with the month already paid. A repair within the landlord's limit is booked and its
deposit taken from the saved card through the same checkout the quote page uses. The saved card is
dropped once the plan has ended and owes nothing. Proved by `src/landlord-plan.test.ts`.

## Charges, payables and refunds carry one effect key (`src/effects.ts`)

A saved-card charge and every refund asked of the provider go through `chargeOnce`, `refundOnce` and
`cardRefundOnce`, and every hosted payment through `payableOnce`. Each records the effect under its key (`effect_intents`, `@handy-os/db`) before the
provider is called, and for a charge or a refund only the caller that claims the key calls. The provider
keeps its own idempotency key; the effect key is the durable record that the call was made.

- A confirmed or refused effect answers a repeat from the record, with no call. A refund the provider
  refuses before making anything, such as one the named payments cannot cover, is refused though it
  carries no reference; a refund answered without one is otherwise held.
- A call that threw or answered `pending` is held as unknown. A later caller only looks: the provider's
  read-only `findCharge` and `findRefund` say what it already holds under the key, and that answer is
  recorded. A provider that holds nothing, cannot say, holds only part of a refund or answers another
  amount leaves the effect held; recovery never calls a create. The books follow the settled row, with
  the provider's own time.
- A refund Ben presses reads what the provider holds under its key on every paid payment of the job
  (`refundOnce`'s `lookFrom`), since an older release may have sent it from more payments than it
  recorded. It reads the job's payments again at each read of the provider, never as they were at the
  press: one taken since may hold a part. A part made or not yet settled on any of them keeps the
  effect held, only every part refused ends it, and a payment whose charge the provider cannot find
  leaves it held. A refusal it did not read that way itself, the provider's answer to its send or one
  recorded before, is confirmed by such a read before it is answered (`apps/api/src/held-payment.test.ts`,
  "never ends that release's split refund as refused…"). Whatever the answer, a refund not made leaves
  the card pending under its key, with Ben: a part the provider can still make may sit beside the
  refused parts a read shows, so no press here moves a card to a new key ("never asks again while a
  split refund stopped after its refused part can still be made"). A new key made safe waits for a later
  change. A card a release from before this one moved to a new key is sent nothing under it while a
  key before it holds a part made or not yet settled on any of those
  payments (`refundOnce`'s `pastKeys`, read by `refundDrewOn`), so the total given back under all its
  keys stays within what was approved; the card keeps the refund pending ("sends nothing under a key
  that release moved the card to…"). The database holds that too: a claim under such a key is refused
  at commit unless it says it read the earlier keys (`earlierKeysRead`, given with `lookFrom` and
  `pastKeys`), so an older build's send under it fails (migration `0209_refund_key_fence`,
  `packages/db/src/refund-pause.test.ts`). While refunds are paused for an update, every desk refund's
  claim that would ask the provider is refused at commit, whichever build makes it; a claim settled in
  the same transaction, recording what the provider already did, goes through. A press asks nothing under an attempt a release from before the
  refund claim recorded, which names no payments (`packages/desk/README.md`).
- A release from before effect keys asked the provider itself and kept no row here. So a press claims
  a key nobody here has claimed only once the provider answers that it holds no part under it, made,
  not yet settled or refused, on any paid payment of the job (`refundAsked`). Any part, or no answer,
  sends nothing. That refund is then read as the provider's own telling is: a complete read that finds
  every part refused leaves the card with Ben, the refund pending under its key, and one that finds the
  whole amount made books it as refunded, on the day the provider made it. Anything else leaves the
  card with Ben as a refund that may have gone back. This release is offered for merging only once
  `pnpm production:serves --contains 6a8a50374` shows one deployment of the effect-key release, or a
  later one, serving each of production's API and worker with no older one left (`docs/deploy.md`,
  "Before the held payment refund release").
- A claim another caller is still answering for is held, and nothing is asked. One older than five
  minutes is held as unknown by the caller that reaches it.
- `chargeOnce` answers `held` when nothing is known, so a caller books no money it has not seen. Where a
  caller always treated an unreachable provider as a failed try (a queue job, the plan's automatic
  booking), a held charge is thrown as `EffectHeldError` and the retry only looks; a landlord's own
  press is answered `waiting`. A night visit's handyman is sent all the same, and Ben checks the charge
  (`packages/orchestration`, night make-safe visits).
- A refund Ben or the founder asks for from a card keeps its desk attempt as its key, so a press, a retry
  and the provider's webhook find one row. `confirmHeldRefund` (`src/refund-approval.ts`) is that webhook:
  it reads the refund under its key, never asking for the money, and the refund card, which already is
  the approval, closes once the refund is confirmed and `refundCustomer` has posted it.
- Money the landlord plan took for a month no longer owed is recorded as owed back in the same
  transaction that finds it unwanted, and asked for after that commits. The plan's clock drives every
  such refund still unsettled: it sends one nobody sent, and only looks at one held.
- A Handy Guarantee refund the provider made only in part, with every part final, is read back with what
  it made once it has been held five minutes (`settlePartialRefund`), read on every paid payment of the
  job: the part is posted, and the rest is asked for once as a new refund. That is the one press that
  moves a card to a new key, in the transaction that posts the part, and the database lets it only past a
  refund settled so (migration `0209_refund_key_fence`). A later key reads that one as posted, not as a
  part that could still be made (`refundOnce`'s `pastKeys`). Any other refund made in part stays held,
  since asking again for its amount would give the part back twice (`apps/api/src/job-cancel.test.ts`,
  "sends the rest once when the provider gave back only part of the cancel’s refund").
- A hosted payment moves no money when it is put up, so a later caller asks for it again under the
  provider's same idempotency key, which hands back the same payable; one answering with another is
  refused. It is keyed as a payable before it is put up (`payableOnce`): a quote's checkout session
  or wallet intent under its checkout's id, a balance link under its invoice and amount, a card page that
  takes a month under a key from the plan's record (the pages opened so far), never a fresh one per call.
  The provider keeps the key with the payment, so its webhook settles the payable by it even when the
  reference was never saved (`settleReceipt`, over `settleChargesByReceipt` in `@handy-os/db`). The same
  receipt settles a saved card's charge whose answer was lost, and records its reference on its
  checkout (`keepReceipt`). A balance link outlives a payment that failed on it, so only a payment settles it.
- While a saved card's charge for a job has no answer, nothing charges the job again and the quote
  page's pay sheet puts up no payment (`heldChargeCheckout`): a charge whose reference was never saved,
  whatever closed its checkout since, and one the provider is still taking whose checkout closed here
  (its hold running out among them). The next press asks after that charge under its own key, and a
  night visit's press is sent with it while it has no answer. The
  Stripe adapter reads a checkout's charge the bank refused after taking it, or one cancelled, as
  declined, so the job is not held for good.

Proved by `src/effect-keys.test.ts`, `src/landlord-plan.test.ts`, `src/balance.test.ts`,
`src/stripe.test.ts`, `apps/api/src/job-cancel.test.ts`, `apps/api/src/quote-page.test.ts` and
`apps/api/src/tenant-repair-booking.test.ts`.

## How the one ledger is held

- `postEntry` refuses an entry that does not balance, an amount that is not whole pence, and an
  account that is not on the chart (`LEDGER_ACCOUNT_TYPE` in `packages/contracts`).
- The database refuses the same at commit, whatever code wrote the rows: an entry needs two or more
  postings whose debits equal its credits, and a posting must arrive in the transaction that wrote
  its entry.
- `ledger_entries` and `ledger_postings` are append-only, like the event record. A mistake is put
  right by a further entry.
- The lint refuses an insert into either table anywhere but `ledger.ts` and the seed.
- Every posting carries its business and, where the money is for a job, the job.
- `paidInPence` reads what customers paid in over a span of days: the debits to the payment provider's
  clearing account and the bank on a customer's payment, a receipt that paid for nothing and a
  landlord's monthly fee. Refunds are not taken off. The desk's vitals show it
  (`packages/money/src/ledger.test.ts`).

## Awaiting the adviser

Each of these is a reading of the guidance that the tax adviser has yet to confirm.

| Question                                                                                                | Where it lives                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| That Handy is the principal on these facts                                                              | the whole package                                 |
| Which categories of work are construction operations                                                    | `CIS_TREATMENT` in `cis.ts`                       |
| The tax point of a deposit taken at acceptance and of the balance when it is paid                       | `recordCustomerPayment`                           |
| The Flat Rate Scheme: eligibility, the sector percentage, the first-year reduction                      | settings `vat.scheme`, `vat.flat_rate_bps`        |
| How reverse-charge purchases sit beside the Flat Rate Scheme                                            | `payoutAmounts`; the amount is kept on the payout |
| The wording of the self-billed invoice and the self-billing agreement                                   | `documents.ts`, `agreement.ts`                    |
| That a home visit, whose terms include small repairs, is wholly within the Construction Industry Scheme | `HOME_VISIT_WITHIN_CIS` in `visit-payouts.ts`     |
| That a Handy-produced statement is a sufficient record for an unregistered handyman                     | `agreement.ts`, the statements clause             |

Income is taken at the tax point, when the money arrives. Year-end adjustments for work paid for
but not yet done are the accountant's.

## The bank

The bank provider (Revolut Business, Wise or Modulr: an open question in the PRD) sits behind the
`sendPayout` seam as `PayoutProvider` (`bank/provider.ts`), configured by `BANK_PAYOUT_PROVIDER` and
`BANK_PAYOUT_API_KEY` ([docs/deploy.md](../../docs/deploy.md#weekly-handyman-payouts)). The live
client for each bank is not built in this release (production payouts and the bank's onboarding are
outside it): a named provider refuses every transfer rather than pretend, and the run puts each
refused payout on Ben's queue. Tests and the V1 journeys run against the recorded fake
(`bank/recorded.ts`), which plays a recording of what a bank answered
(`bank/recordings/weekly-run.json`: invented counterparties and references, no account numbers) and
keeps every request it was asked. It refuses to exist on the production host.

## Not built

- **No live bank client.** The seam, its configuration and the recorded fake are built; the HTTP
  client for the chosen bank is not, and the bank is not chosen. `stripe.ts` takes customer card
  payments and refunds; V1's manual bank-transfer recording is described under
  [the balance invoice](#the-balance-invoice) and remains Ben's way to pay while no bank is configured.
- **The run is a queue job, not yet a durable scheduled workflow.** The durable workflow runtime
  (DBOS Transact) is on main and the worker starts it, but the weekly run has not been moved onto
  it: `payout.weekly_run` still enqueues the following week's run itself. When the schedule moves
  it calls the same `runWeeklyPayouts`.
- **The durable file store.** `object-store.ts` is the one S3-compatible adapter. The production
  API and worker give it the boot-checked `OBJECT_STORAGE_*` variables
  ([docs/deploy.md](../../docs/deploy.md)), and the row says `stored`. The `FILE_STORE_*`
  variables are read only by `documentStoreFromEnv`, for local or standalone wiring: with none set,
  outside production, the in-memory fake remains and the row says `local_only`, and a restart loses
  the bytes. Those variables and their rules are in
  [docs/object-storage.md](../../docs/object-storage.md).
- **Nothing is filed with HMRC.** No verification call (Ben records HMRC's answer), no monthly
  return (its figures are exported from `cisReturnFor`), no VAT return filed. The founder downloads two
  things from Settings, worked by code from the ledger and never by a model, for an adviser to check
  before anything is filed: a quarter's VAT return figures (`vatReturnFor`: boxes 1, 3, 4, 5, 6 and 7,
  each payment read under the scheme recorded on it, with the construction reverse charge from the
  payout rows; boxes 2, 8 and 9 are not supplied) and a plain-CSV bookkeeping export
  (`bookkeepingExportFor`: sales, refunds, money paid for nothing, payouts, CIS booked and CIS
  actually withheld, and VAT, with cash kept apart from bookings). A job's refund is read under the scheme of its latest
  payment up to then, and a landlord plan refund under the scheme of the receipt it gives back. A sale
  or payout no payment explains, such as a plan fee, is read under the registration and `vat.scheme`
  history at its date; where that history does not reach the date the return claims no scheme for it
  and says so. Box 7 leaves out a purchase approved while on the Flat Rate Scheme unless it
  was reverse-charged, judged by the payout's own reclaim or the scheme when it was approved, and its
  reversal follows it. VAT charged is the invoice's VAT, signed (a standard-rate refund shows the VAT
  given back) and is blank where only a Flat Rate liability is known. Only what the records prove is reported, and the owner API returns an unavailable box as null (the screen and CSV read the same value; a quarter whose sales and purchases no record proves states no scheme; an empty quarter has nothing to warn about). Box 6 is marked unavailable (shown blank in the CSV with a line saying why) when a sale or refund whose contribution depends on the scheme has no single recorded one (a job paid under two schemes, a plan receipt whose scheme history changed between its provider date and when it was settled, or nothing recorded behind it), Box 7 when a handyman payout that is not reverse-charged has no scheme recorded at the purchase, and VAT charged is left blank on such an entry while its recorded VAT liability stays in the boxes that rest on the ledger. The return also carries a warning line whenever an entry has no provable scheme, and then lists only the schemes some record proves. Quarters are picked by first-of-month start, the Flat Rate percentage is
  today's setting, and fees are the ones the provider reported (`recordProviderFee`). A fee already on the payment is read and booked after the webhook settles it, apart from the booking: a failed lookup still books the payment and the webhook answers 503, so the provider delivers again, while a slow one only delays that answer. A fee that appears on the charge later arrives as Stripe's `charge.updated` event, and is booked by the same key, so the two paths never post twice. That event answers 503, and is delivered again, while the payment is ours but its fee is not ready or its reference is not stored yet (a landlord plan's charge stores it when the card page settles), and 200 once the fee is booked. Both paths date the fee by the provider's balance transaction, so the order of delivery never moves it to another month. The landlord plan's charges need the same `charge.updated` event for their fee. A payment taken before this shipped has no fee row unless its notice is delivered, and no backfill runs. The figures those need are in the ledger (`vat_control`, `cis_control`) and on the
  payouts.
- A refund Ben resolves, or the founder once a refund Ben chooses to give takes the job's refunds
  together past £250, goes back through the provider's `refundPayment` first. A refund for a job the
  desk cancelled has no limit: it asks for what the job was paid and has not had back when it is
  tried. Only when the provider confirms it is it one ledger adjustment
  (`refundCustomer`): income already taken is reversed first, then anything still held unallocated.
  A press books it, and takes its tax point, when the provider made it, as the provider's webhook
  does, so a refund an older release or an earlier press asked for lands in the period it was made in;
  the card closes when it was pressed.
  A refund the provider refuses, or has not yet confirmed, posts nothing.
  The invoice is not voided or reissued. Money that arrives for a checkout already closed is held
  unallocated and raised to the desk; deciding on it is still a person's, and this refund is how,
  except a night make-safe visit's charge that bought nothing, which orchestration gives back at once
  from what the job holds unallocated (`from: 'unallocated'`), so a sale made on the job since stands.
  A refund card for one held payment (`heldPaymentKey`, rule H14) asks the provider for that payment
  alone when Ben presses Refund and posts it from what the job holds unallocated, so the sale another
  payment made stands. Whether another refund on the job already spent that payment is read from the
  provider's read-only `refundDrewOn`: one read of that payment's charge, for every key those refunds
  were asked under. When the provider cannot say, or cannot find the charge, the payment stays held,
  its card goes back to Ben and no refund asks for it.
- No record of a vetted substitute's checks: the agreement gives the right; recording its use is a
  later change.
- No reduced-rate declaration for mobility work, and no quarterly Making Tax Digital file.

## The balance invoice

The customer has one invoice. A payer named on the quote (`setPayerName` in `@handy-os/identity`) is
who it is made out to; the invoice stays on the customer's account, at the same address, and once it is
presented the name can no longer change. After the handyman signs off, the customer confirms independently and
the thin completion check passes, the balance is what that invoice still has
outstanding: presented, not issued again. The rules below describe job-completion invoices; opening
invoice collection and its stricter opt-out rules are owned by
[docs/cutover.md](../../docs/cutover.md#opening-invoice-payment-links).

- Customer invoice collection requires both sign-offs, no open blocking job exceptions (which cards
  block is owned by `holdingExceptions` in `@handy-os/desk`; a note the desk lists under Good to know
  and a notice that could not be sent to the handyman do not), and verified before/after
  photos for each task (or a finished-work photo when there are no tasks). The deterministic thin check
  also holds an unhappy customer verdict for Ben. A failed check presents no invoice. When every
  failure is the handyman's to put right (his photos, the leftover report, his sign-off), it goes back
  to him first with what is missing listed, and is checked again two working hours later
  (`handyman.backstop`, the founder's decision of 18 Nov 2026); otherwise, or if it still fails then, it raises
  `completion_validation_failed` on Ben's exceptions queue. That card does not stop the check itself
  and cannot be closed by hand: a check that passes clears it. The check runs again, from the persisted
  confirmation under the job lock and without rewriting the customer signature, when the last other
  card holding the job is resolved, when a before or after photo is confirmed, when Ben presses Check
  it again and at the two-hour backstop. Only the customer's answer or the backstop raises the card; any
  other recheck can clear it. For an unhappy customer Ben asks the handyman to put it right, free to the
  customer (ruling 140), giving the job to one first when nobody holds it: the handyman is told, reads
  the customer's words on the job, and the card goes until the customer answers again. Ben can also
  refund money received, which changes neither the invoice nor the amount still to pay. Ben's queue
  shows the current failure codes and issue reason from the completion record, rather than the original
  exception snapshot. The customer can also confirm corrected work through the same link. A pass queues
  durable invoice presentation; the customer quote-link route also presents immediately through the same
  money seam.
  `signOffJob`, contractor paperwork and contractor payouts are not gates for customer invoicing or pay.
- It falls due 14 days after presentation (`BALANCE_DUE_DAYS`). The unpaid balance stays payable
  after that date; the provider is not given an expiry. Stripe uses a Payment Link limited to one
  completed payment, opening a fresh Checkout session when the customer returns. The customer
  quote route returns her to that quote page after payment. Worker presentation does the same
  when a quote link and web origin are available; otherwise the provider uses its default return.
  Service callers supply this destination through `completeJob`'s optional `returnUrl`.
- Reminders go on days 7, 14 and 21. A reminder's opening words come from the UK date it is sent
  on (`reminderLead`): before the due date it is friendly, on it the balance is due today, and only
  after it is the balance overdue. Day 30 tells the operator and sends the customer nothing
  (`INVOICE_REMINDER_STEPS`).
- With a stored marketing-only withdrawal the invoice and its three reminders go on one channel:
  email where there is one, otherwise WhatsApp (rulings 213 and 227). An all-contact withdrawal still
  gets the invoice once, on that one channel, and gets no reminder; the unpaid invoice is on the
  operator's list from day 7
  (ruling 214). Call-only preferences do not change this text/email plan. The
  [communication preference policy](../../docs/desk-rulebook.md#notification-and-message-tone) owns how incoming
  messages map to these scopes, including bare STOP and UNSUBSCRIBE.
- Inside the 24-hour WhatsApp window the full notice goes as free text. Outside it the invoice and
  each reminder go as an approved template, configured by `invoice.whatsapp_template` and
  `invoice.reminder_whatsapp_template`, each with a real Twilio ContentSid (`HX` plus 32 hex digits)
  in `id` and the map of its numbered variables to the notice's
  invoice number, balance, due date and pay link. Both are unset until the captain submits the
  templates. With no template the same words go by SMS. A confirmed WhatsApp rejection or failure
  of an accepted send can go by SMS too: the invoice's senders say so in the comms registry. Other senders still do not turn free text into SMS when the window is shut.
- A notice is judged as a whole across every channel planned for it (`noteBalanceNoticeUnreached`).
  Pending and unknown sends remain unresolved, so neither establishes non-delivery. Provider
  acceptance or an actual delivered receipt on any attempt keeps the invoice off the undelivered
  list, including retained delivery evidence from an attempt replaced by SMS. Acceptance alone does
  not prove customer receipt. Confirmed-failure callbacks repeat classification using the original
  notice key, so a retry can recover a lost classification transaction without resending.
  Notice planning also raises an outstanding invoice immediately when there are no available channels, except for reminders
  suppressed by do-not-contact, which use the day-7 operator exception.
- A presented invoice with no pay link is on the operator's list at once (`no_payment_link`): no
  reminder can be sent for it. For balances carried across at cutover, see the
  [opening invoice payment-link step](../../docs/cutover.md#opening-invoice-payment-links).
- The PDF is the branded invoice with VAT itemised on each line. It carries the provider's pay link
  and no bank account. It is kept in the document store under a key with an unguessable token,
  which is the customer's link to it: the invoice message carries that link, the quote page shows
  it once the balance is presented, and the API serves the PDF at `/public/v1/invoices/:token.pdf`.
  The phone and mailbox on it are the business's own sender identities. Standard PDF fonts stand in
  for Poppins, which this repository does not carry. A character those fonts cannot draw is replaced, so a name cannot stop the invoice being presented. Insurance,
  review, DBS and next-day claims are settings (`invoice.public_liability`, `invoice.review_summary`,
  `invoice.dbs`, `invoice.insured`, `invoice.next_day_slots`) and are printed only when set. Quote
  and booking pages show policy proof only when `insurance.policy` contains the insurer, policy dates
  and approved limit wording, and only while its dates cover today; it has no default. The quote
  page's proof statements (`proof.invoice_records`, `proof.proof_of_work`) are settings too, with no
  default and no screen to edit them yet; the invoice does not print them. Every invoice
  carries the put-right promise (no charge within 12 months of the job) and that legal rights still
  apply.
- The amount asked of the provider is the invoice's outstanding balance. Accepted extra work adds
  its lines to this invoice, with VAT on every line, and the balance becomes the new outstanding.
  Accepted work that would take the invoice below what the customer has already paid is refused
  (`TotalBelowPaidError`, `below_paid` at the API), and a `below_paid` card goes on Ben's queue.
  The handyman's pay follows the [quote's pay contract](../quoting/README.md#the-quote-agents-draft-wp5).
- A customer date change confirmed inside 24 elapsed hours of the
  [booked UK slot start](../scheduling/README.md#working-days-and-capacity) adds £15
  (VAT inclusive) to the existing invoice through `addLateDateChangeFee`, once per confirmed change.
  Exactly 24 hours ahead is free (rulings 136, 230, 252; `date-change`). While a desk-requested
  move to another day is open, confirmation is free regardless of the time remaining
  (`apps/api/src/job-move.test.ts`). The fee is a `fee` line,
  so it never increases the handyman's labour or materials. A later accepted extra-work quote keeps
  it. A paid invoice reopens for the fee; the existing balance-payment path collects it. Holding a
  proposed date charges nothing and leaves the original booking in place.
- Moving into an evening charges the quote's frozen standard fee (£65 by default); moving out gives back the fee the booking was actually charged, which is the frozen Priority evening fee (£120 by default for a newly priced quote) when it was booked as Priority, and the frozen amount of an older or custom-priced booking otherwise.
- A move into or out of an evening (a business quote's `evening_fee` line) adds or removes that
  line through `moveEveningOnInvoice`, whoever moves it. Out of an evening, any of the fee already paid
  stays on the invoice as a line of that size, so nothing is owed, and a refund of it goes to Ben's
  queue (one card each move out). A move back into an evening withdraws only a card whose refund Ben
  has not started; a refund already made, or still with the payment provider, stays on the invoice as a
  line and the move back charges the fee again.
- A move into an evening also ends a paid two-hour window (`arrival_window`), which is daytime-only:
  the customer agrees to its price first (`acceptedWindowPence`, on a change of date and on picking a
  day after losing one), the line named by that option comes off the invoice at the price actually
  charged, discount included, and what was paid for it, less any evening fee now owed, goes to Ben's
  queue as its own refund card, kept apart from the evening's: a move back into an evening never
  withdraws it, and a later move out counts it, so the window is credited once.
- **Agreed pay** (`agreed-pay.ts`, table `agreed_pay`): a row is written when a handyman becomes a
  job's lead (`assignLead`), when the customer approves a new version or adds a payable extra while he
  holds it, and when a gift is paid for after Ben placed him. A lead with none gets one at sign-off. The
  Feed after claim, Work, Day, the desk, statements and sign-off read the live row (`liveAgreedPay`);
  a handyman's own screen asks for his own row, so a job that changed hands never shows him the next
  lead's figure. Before a claim the Feed shows the quote's figure. Checkout writes the row again when it
  settles what she kept, the options, the route band and the gift, on the version she paid, which Ben
  may have replaced since. A later row for the same version is written when its figures change, and an
  unchanged repeat adds nothing. A version the desk approves, with no customer acceptance, gives a lead
  with no row his first one and never revises an agreement he already has. Rows of an assignment are ordered by `revision` (1, 2, 3), never a
  clock, so a return to an earlier amount is still the newest row. The `pay.agreed` event carries the
  `causeId` of the acceptance (extra work's version, an option addition, a checkout) and its change is
  the new figure less the one he held, or the standing figure when he had no row: a notice of that
  acceptance reads it back by that id. The worker runs the backfill from its start and again after the
  deploy overlap, never as a queue job or a migration, and tries a failed pass again (a minute apart, up to 20 attempts): a lead with no row
  gets a `backfilled` one, and one whose job an older build changed after his newest row gets a new `backfilled` row for each customer acceptance after it (a paid checkout, extra work accepted, options added after booking), never for a desk approval. Sign-off
  does the same for its own job.

  A checkout is agreed on what it was paid for, and extra work accepted since keeps the options and route band that checkout was paid with: its version without an option an abandoned checkout added
  to it (an option is the checkout's that opened with it, or opened after it), and without what was bought after booking (each such purchase is agreed on its own). Its route band is the
  one it recorded, else the choice the version held when it opened, and a band the record cannot prove (no event ever recorded it, or only choices made after the checkout opened are on record) is
  taken from the paid version's own choice, never a later version's, with an `agreed_band_unproven` card for Ben, raised whether or not the figures change, that holds neither completion nor the invoice. An acceptance that
  changes no figure records `pay.acceptance_settled` (`no_change`), and an older acceptance found behind a newer row
  records its own change the same way (`recovered`), never as a row ahead of that row; a notice reads these, so a row on
  the same version never stands for an acceptance's result. An option notice queued before purchases had a stable
  id cannot be matched and is held for Ben, not retried. A changed-work notice whose final failure, the one the queue reports when it gives up, was a wait for pay (or a lost lease), with its own acceptance identifiable (its result still unrecorded, or already recorded since) and no answer from the send gate for its message key (a known send is never queued again), is queued again, unchanged and under the same message key, every hour, whether or not Ben's held message was raised yet and whether its amount was recorded before or after the queue gave up; it goes out once with its amount, and the held message then closes. A notice Ben closed, one that failed for another reason, an unmatched older one, one for no accepted change and one already sent are not resumed. A lead with no row keeps the changes the records prove for his tenure (each against the acceptance before it;
  the job's first acceptance has none), recorded as `recovered` results whichever path writes his first row, without altering his current pay.

- The agreed pay is worked out from the approved quote through quoting's one work-pay reckoning (`workPayOfVersion`: labour without receipts or the stored band, plus gift pay) and the route band the checkout charged (see
  [`payOf`](../quoting/README.md#the-quote-agents-draft-wp5)). Legacy versions preserve their approved
  labour share rather than applying a later pricing setting. Revisions with answered lines retain
  that share through handyman and operator approval, including held extra work; proved by
  `packages/quoting/src/price-writer.test.ts`. Checked day receipts are reimbursed at cost.
  Ben's **Payments** list (`/desk/payouts`, opened on the desk's Today screen, where a **Payments due**
  card stands while one is unfinished) lists jobs at `verifying`, `done` or `closed` whose
  lead handyman's payout is absent or not yet paid, including jobs waiting on blockers. It orders
  jobs by creation time, oldest first, with job id breaking ties, and has no newest-jobs cap. Each card
  shows the handyman, owed amount, materials and what is missing, and opens the job's payment controls.
  A handyman who started the job and left it is not its lead: his part (see the rule above) is a separate
  payout that Ben approves from the job's money view after the job is finished and paid for, never as
  part of the lead's sign-off, and a part of £0 makes no payout. An unpaid part is its own line in the
  list, after its job's lead line (job creation order, then payout). In Payments due its row opens only that
  payee's controls, and the lead's row shows a note while a part is still undecided, with a link to the job; Owed
  money opens the whole job. The lead's line stays until the lead's payout is paid. A part is held by the job's own
  blockers and by its payout snapshot's paperwork; a £0 decision only by the job's. Its transfer is
  recorded against its own payout (`payoutId` on the job's manual-payout request, which the lead's
  default keeps with all its checks) and reversed through the same reversal. Neither closes the job:
  `signOffJob` stays the lead's.
  Payout approval requires validated dual completion, completion photos, full customer payment,
  approved pay, a lead handyman and checked receipts; a balance presented on a staff member's word
  stands in for the completion and the photos. The money package's read-only `previewPayout`
  checks the same tax, agreement, self-billing and statement facts as approval, so missing paperwork
  blocks the desk action before a payable is posted. `signOffJob` posts that payable and retains
  the property-record closure for a job still at `done`; a job already `closed` can have its
  payout approved without closing it again. This is payout approval, separate from customer
  completion and invoice collection, which do not require Ben.
  His app retains finished work and shows owed, paid, materials, the recorded payment date,
  and any tax withheld or VAT added. A job's agreed pay and its reimbursable materials are shown
  as separate figures. Nothing is owed on a job until payout approval makes a payout; after
  approval, owed is the net payable.
  Recording requires the exact approved amount, a bank reference, a non-future date and Ben's
  confirmation that the transfer reached the handyman; current completion, photos and
  customer-balance blockers still apply, and so do checked receipts for the lead's transfer (a part pays no
  materials and is not held by them). Statement facts use the approved payout's snapshot.
  Recording moves the amount from owed to paid once and removes it from Ben's owed queue.
  The recording posts to the bank account and calls no payout provider. A bank reference may be
  reused across transfers; repeating the same payout record is idempotent, while a different
  reference or date for an already recorded manual payout is refused. It sends no money and
  promises no payment day. Pay tiers are not built.
- A dual sign-off validation pass queues `invoice.present` in its transaction; the customer quote route immediately
  calls the existing balance presenter. The worker retries that same presentation after a provider
  failure or interrupted request; its provider key, invoice and outbound notice keys stay the same.
  Customer payment settles through the existing verified balance webhook.
- `completion-to-manual-bank-transfer` is the scripted V1 regression through the real API routes,
  including duplicate completion, webhook and bank-transfer records, unpaid and missing-paperwork
  refusals, receipt reimbursement and the handyman's finished-work view.
- Payout approval records a `done` job on its property as `closed`; it does not stand in for the
  independent handyman and customer completion confirmations or gate the customer's invoice.

## Staff fixes

Four changes a staff member decides for a job the ordinary path cannot finish: no handyman closed it
in the app, the customer agreed a charge outside a quote, or its balance came over from the old app. Each takes the person as its actor (a
`party:` actor, never a system one), and the operator program's money commands are their one caller
([docs/deploy.md](../../docs/deploy.md#money-fixes)). Proved by `src/staff-fixes.test.ts`.

- **A balance presented on a person's word.** `completeJob` with `vouched: true` presents the balance
  without the completion check: no after photo, no sign-offs and no cards holding the job are asked
  for. Everything else is as a finished job's presentation, and `invoice.completion_vouched` records
  who vouched, under them. `balanceToPresent` reads the invoice it would present, under the same
  rules, writing nothing. The same word stands in for the completion photos at payout sign-off
  (`completionVouched`, read by `payoutBlockers`), which stays a staff member's approval on the desk:
  the handyman is paid once the customer has paid the balance, with his tax and statement paperwork
  checked as for any payout.
- **A line taken off.** `removeInvoiceLine` takes one line off a job's live invoice, named by its
  place and the amount it charges, before the balance is presented. Totals, VAT and the scheme flag
  are worked again from the lines left; the deposit asked is never more than the new total. It posts
  nothing, since an invoice reaches the ledger only as it is paid, and leaves the accepted quote and
  the handyman's agreed pay as they were. Refused once the balance is presented, for the last line,
  and where the new total would be less than what was paid; a total equal to it marks the invoice paid.
  The caller passes the lines of the quote the invoice was priced from (the accepted version), and
  `invoice.line_removed` records the key of the quote line the line charged for (`quoteLineTakenOff`):
  with no name shared between a quote's line and the invoice's, and a discount at sale changing the
  invoice's price, it is found by category and kind. The invoice charges the quote's lines in order,
  so while it holds one line of that work for each quote line of that work still charged, its place
  among them names it; otherwise the invoice's other lines of that work claim the quote lines they
  charge exactly, and the nearest price decides. An extra-work quote accepted later
  (`extendInvoice`) prices the invoice again from a version that keeps quote lines under their keys,
  and leaves that line's part off (`chargedAgainstInvoice`); a version that dropped or replaced the
  line has nothing to leave off, so no other line is taken off, then or later. A fee, a line staff
  added, and a line no quote line charges record no key.
- **A line added.** `addInvoiceLine` adds one line of work the customer agreed to (a second visit,
  say) to a job's live invoice before the balance is presented: labour or materials in one of
  `WORK_LINE_CATEGORIES`, never a fee, at the highest VAT rate the invoice already charges. Totals,
  VAT and the scheme flag are worked again, an invoice paid in full opens again, and it is recorded
  as `invoice.extended` under the person. Like a removal it posts nothing and leaves the accepted
  quote and the handyman's agreed pay as they were; refused once the balance is presented. The line
  is marked `outsideQuote`, so an extra-work quote accepted later (`extendInvoice`), which prices the
  invoice again from that quote, keeps it as it keeps fees. `invoiceAgainstQuotePence` counts both,
  less the lines taken off, when the customer's page and the desk state the invoice from the quote,
  and the margin check of a paid job's revision (`contributionBasis`, in quoting) judges the same
  lines.
- **A fix made once.** A line added or taken off again exactly as before (the same place and amount
  on an invoice of as many lines) is refused with `MoneyRuleError`, changing nothing: its event's
  key names that change, and the record holds it once.
- **A carried-over balance voided.** `voidOpeningInvoice` voids an unpaid opening invoice (one the
  cutover import made) and reverses its opening entry, `debit owner_equity / credit
accounts_receivable`, in the same transaction, so it leaves the operator's list and its reminders
  send nothing. Refused for an invoice Handy OS issued, one with any payment against it, a job whose
  receivable is less than the invoice, and one whose pay link the provider has not withdrawn: the
  caller asks `cancelPayment` first and passes the answer in `withdrawn`. Stripe's `cancelPayment` on
  a balance link deactivates it and expires every checkout already opened from it, answering paid
  when one was paid first (`src/stripe.test.ts`, "withdrawing a balance link").

## The fallback: the agent/marketplace model

**Documented, not a build target.** In the agent model the handyman, not Handy, sells the job to the
customer, and Handy arranges it for a fee. VAT then falls on Handy's fee rather than the whole price
while the handyman is unregistered.

It is not built because the business as designed is a principal: Handy sets the price, takes all the
money, chooses who is offered the job, owns the customer and guarantees the work. Claiming to be an
agent on those facts fails in the expensive direction, with VAT assessed on the full price of past
jobs and not recoverable from customers. Acting as principal and switching later costs nothing
backwards.

Moving to it would be a change to the product before it is a change to this package:

1. The quote and contract name the handyman as the supplier of the labour.
2. The price is his: he can accept, change or refuse what the engine proposes.
3. The customer's payment for the work belongs to him from the moment it is paid, and he carries the
   risk of non-payment and refunds.
4. Handy's fee is a separately stated charge, with VAT on it.
5. He is answerable to the customer for the work; Handy's guarantee becomes a limited, separate promise.
6. He declares the whole job price as his turnover, which brings the VAT and Making Tax Digital
   thresholds much closer to him, and takes on the customer's invoice and refunds.

In this package it would mean a ledger in which the customer's money is held for the handyman rather
than earned by Handy, invoices in his name, a fee statement in place of the payout statement, and the
threshold watch measured on job value. None of that is started.

## Pre-launch approved pay backfill

Migration `0040_prelaunch_approved_pay` fills missing labour-share snapshots on
versions with an approver, including offered and superseded versions, using the
valid share setting recorded for the same business. Existing snapshots and
unapproved versions remain unchanged. A missing or invalid business setting
aborts the migration for reconciliation rather than guessing a share.

This is a one-off pre-launch data correction authorised on 9 October 2026:
there are no live customer jobs and staging was wiped. The migration temporarily
disables only the quote-version event guard within its transaction to populate
historical pricing metadata without inventing new approvals, then restores it.
It must not be reused as a policy for recovering historical live pay. All new
approvals of share-based versions persist the share; their approved pay displays and payouts use
the snapshot and never substitute the current setting. Price-card versions follow the
[quote's pay contract](../quoting/README.md#the-quote-agents-draft-wp5). For cutover approved pay, see
[the import guide](../../docs/cutover.md#approved-pay-at-import).

Refunds, payout transitions and reversals serialize on the job row before locking payouts or
posting money. The lock lasts through anomaly checks and the ops reversal’s card cleanup. Weekly
pickup locks jobs in id order before payout transitions. Proved by `job-money-contention.test.ts`.

## Handyman pay and materials

**Status: new.** **Source:** V1 brief, "Handyman pay and materials" (README.md lines 1382 to 1390 at 56170d92f), copied word for word.

The founder settled that every handyman screen, including quote approval, shows his pay only,
never the customer's price. He sees material costs where the existing data provides them.
This replaces ruling 263's customer-price visibility for the handyman.
For the weekly payout run, CIS statements and the current bank-provider limitation, see
[the money guide](README.md#the-rules).
See [the web app README](../../apps/web/README.md) for the implemented quote-check behavior.
For approved pay, payout approval and manual bank-transfer recording, see [the money guide](README.md#the-balance-invoice).
