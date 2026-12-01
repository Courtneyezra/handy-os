# Cutover from Handy Services

The cutover importer is a one-business, offline operation. Its preview has been rehearsed against
the live databases, which changes nothing; it has not been applied. Running it for real requires the founder's approval on the cutover
date. Never place a source connection string, source export or report containing production row
references in this repository. Keep reports in the restricted operations directory outside the repo.

## Preparation

Deploy the Handy OS migrations first. Create the destination business and its operator party before
importing: bootstrap creates the business, and the operator program's `staff-add` creates the
operator and prints the party id the importer takes as `--approver`
([deploy.md](deploy.md#the-operator-program)). Obtain a dedicated source database role with SELECT access only to the tables listed in
`tools/cutover/source.ts`; the importer additionally opens `BEGIN READ ONLY`, sets repeatable-read
isolation, and closes the snapshot with ROLLBACK. The destination uses `withBusiness`, the application
role and row-level security. The two connection URLs must point to different databases.

Freeze old-app writes, bookings and payments for the final preview/apply pair. Set the two URLs through
the deployment's secret environment, never command-line arguments or a committed dotenv file:
`SOURCE_DATABASE_URL` for the old app and `DATABASE_URL` for Handy OS. Do not use production source
data for development or tests.

## Preview and apply

From the repository root, with Node 24 and the pinned pnpm installed, run
`pnpm install --frozen-lockfile` to install the maintenance tool dependencies, then:

```sh
pnpm exec tsx tools/cutover/cli.ts \
  --business "$CUTOVER_BUSINESS_ID" --approver "$CUTOVER_OPERATOR_PARTY_ID" \
  --agreed-labour-shares "$CUTOVER_AGREED_SHARES" --cutover-at "$CUTOVER_INSTANT" --report "$CUTOVER_PREVIEW_REPORT"
```

`CUTOVER_INSTANT` is the fixed UTC cutover instant, reused unchanged on every rerun. The operator
stands behind prices already sent by the old app. The default is dry run: it executes the complete
write path, including events and opening postings, then rolls back the destination transaction.
Neither rows nor outbox messages survive. The JSON printed and saved includes every source row's id,
its outcome, destination id where available, and every skip reason; no contact details or customer words are printed. Report paths
must be new: the command never overwrites a report, and a failed run removes the report it opened.
A refusal of the importer's own (a fingerprint mismatch, a missing permission, totals that do not
reconcile) is printed; a database or connection error is not, so no credentials or row values reach
the terminal.

Review each table's `source = imported + existing + skipped` counts. For unpaid invoices,
`sourcePence = importedPence + existingPence + skippedPence` must hold exactly, and `unquantifiedRows` must be zero. An invalid source balance is
reported by row and blocks apply. Resolve all unexpected
skips before approval, especially identity conflicts, missing contractors, overlapping bookings,
unknown slots and balances that do not reconcile. Closed/expired quotes, staff logins, revoked
suppressions and invoices that are not issued and unpaid are expected exclusions. SKU/category rows
are reference inputs, reported as existing; skill rows are incorporated into the contractor profile.
Reconcile by hand every unpaid invoice skipped because another invoice on its quote is marked paid.
The report's unpaid totals include issued sent/overdue invoices, including rejected balances.

After founder approval, use the preview's fingerprint and the same frozen source and options:

```sh
pnpm exec tsx tools/cutover/cli.ts --apply \
  --business "$CUTOVER_BUSINESS_ID" --approver "$CUTOVER_OPERATOR_PARTY_ID" \
  --agreed-labour-shares "$CUTOVER_AGREED_SHARES" --cutover-at "$CUTOVER_INSTANT" --expected-fingerprint "$CUTOVER_FINGERPRINT" \
  --report "$CUTOVER_APPLY_REPORT"
```

A changed snapshot, business, approver or instant fails the fingerprint check. Apply commits all
accepted rows in one transaction; a database error rolls everything back. Individual validation
skips roll back their row's related writes. A rerun identifies source rows through scoped stable ids
and event idempotency keys; it preserves rows already imported. A per-business advisory lock
serialises importer runs. Do not allow normal destination traffic until reconciliation is complete.
Keep the final reports with the cutover record; compare counts and opening receivables with the old
books before switching channel webhooks or reopening payments.

Production runs on its soft-launch number until this day; the main business number and its webhooks
stay with the old app. Moving Handy OS to the main number is a sender change, made last:
[deploy.md](deploy.md#from-the-soft-launch-number-to-the-main-number).

## One-time inbound currentness cutover before real traffic

The approved `legacy-currentness` decision accepts the staged runtime behavior with
this manual pre-go-live prerequisite. This document does not record that the step
has been performed. Keep inbound webhooks, consequential queue work, booking and
payment traffic paused during this review, before switching channels or reopening
payments. The founder's production-access and switchover approval above still applies.

1. In the authorized business-scoped maintenance context, run the operator program's
   read-only `attribution-preflight` command ([deploy.md](deploy.md#the-operator-program)).
   It runs the existing `unresolvedAttributionPreflight(scope)` in a read-only transaction
   and prints, as JSON, the unprocessed, unattributed inbound
   turns lacking trustworthy attribution, nonempty recorded candidates or hold
   provenance; it exits 3 while there are any. Include empty-candidate `UNKNOWN` entries. Keep the source turn and
   conversation IDs in the restricted cutover record, not this repository. Inspect
   existing routing holds and material recovery cards as well: absence from the
   UNKNOWN report does not mean an existing hold has been disposed of.
2. Ben reviews each listed source, its full burst and the actual conversation/job
   records. Use the existing which-job hold/route/close services and desk actions.
   A source without a hold must enter the existing hold flow before its routing or
   closure can be recorded; `holdForWhichJob` accepts the source/burst turn IDs and
   only job IDs established from that review. Do not guess or backfill arrival
   candidates, infer all customer jobs, or use the conversation pointer as proof
   that another job is unaffected. If the affected job context or erased source
   cannot be established, keep the entry unresolved and do not switch traffic.
3. Route a held source to the evidenced job through the existing route action, or
   close its hold after Ben has actually dealt with it. Routing is attribution,
   not material disposition. For material work routed to a job, its current
   authorized human owner must record the actual disposition and note through the
   existing communication recovery or attributed held-message close flow. Resolve
   each independent scope review separately. Nothing in this step authorizes an
   automatic send, refund, price change or release of another source's obligation.
4. For each inventory entry, retain its source/burst IDs, evidenced job context,
   deciding party and disposition in the restricted cutover record. Cross-reference
   the existing `turn.held_for_job`, `turn.job_attributed`, `turn.hold_done` and
   recovery `exception.resolved` records as applicable, including the actual owner's
   note in the erasable exception row for a material recovery. A routing event or
   disappearance from the UNKNOWN report alone is insufficient disposition evidence.
5. Re-run the read-only inventory (the same `attribution-preflight` command) and review all
   outstanding holds/recovery cards.
   Ben signs off that every inventoried source has the required actual disposition;
   any unresolved entry prevents switchover. Keep this evidence with the final
   cutover reports before the founder authorizes real traffic.

This is a one-time manual cutover step, not automatic legacy reconciliation or a
new runtime fence. The UNKNOWN preflight reports evidence gaps and does not block
consequential actions itself. Recorded authorized candidates protect their bounded
candidate set; universal future-arrival protection is not established for
empty-candidate UNKNOWNs, and natural-language recognition remains finite. Do not
claim that this cutover has occurred from a passing synthetic test or an empty
UNKNOWN report alone. Individual PR/CI readiness still requires its normal gates;
distinct combined four-lane journey acceptance remains a separate requirement.

## Mapping and limitations requiring cutover review

Source timestamps without a time zone are interpreted as UTC wall-clock values, matching the old
app's writes. The source reader converts them to UTC instants before driver parsing, so the import
does not depend on the machine's time zone. Booking, availability and invoice calendar days are
then derived in `Europe/London`. The synthetic regression in `tools/cutover/import.test.ts` runs
in `Asia/Ho_Chi_Minh` to check this boundary.

- Properties retain the service property address, postcode, access notes and owner link. A job with
  an unimportable linked property is skipped; an unlinked quote/invoice can retain its own address.
- A record with a postcode and no street moves with the postcode as both its first address line and
  its postcode. A full postcode (however spaced or punctuated) or a district alone counts; a property
  holding neither a street nor a readable postcode is skipped. A quote or invoice linked to a
  postcode-only record keeps its own street, or its own postcode when that differs, as a property of
  its own. The street is still unknown: the quote page asks for it, and recording it moves only that
  job.
- Parties come from active service clients, active contractor users, open jobs and active
  suppressions. Phones and emails use the destination's canonical identity parser. Matching contact
  addresses join an existing party; conflicting addresses require manual identity reconciliation.
  Credentials, sessions, access codes, Stripe keys, payment methods and login grants are excluded.
- Live `comms_opt_outs` become opt-outs on every address that parses (the phone key, the E.164
  address and the email key), each under the party that already holds it; addresses nobody holds
  share one new party. A suppression never waits on identity reconciliation. An address that does not parse is named in the row's reason.
  Revoked rows are excluded; no affirmative marketing consent is inferred. Suppression evidence text is not copied.
- `personalized_quotes` become version 1 through the one price writer. Preserve `base_price`,
  materials-with-markup and deposit in pence, without repricing. Legacy discounts are kept in the
  aggregate price. Work minutes preserve verified/scheduled/estimated duration from the legacy lines;
  open quotes missing a trustworthy duration and split scopes with deferred lines require manual
  reconciliation and are reported as skipped. Detailed legacy line prices are not reinterpreted. Already sent prices are approved
  by the specified destination operator. Existing URL tokens, delivery tracking and price-lock clocks
  are not copied: review and reissue links through normal quote services before customer use.
- An imported quote is not posted to the handymen's Feed, so the move starts no offer clock, alerts
  nobody and writes to no customer. Its job is posted when its next quote version is written, as a
  revision or reissue does. The operator program's `feed-backfill` posts every quoted job that has no
  post, moved ones included, so do not run it after the move unless that is meant.
- The active booking engine reads accepted `contractor_booking_requests`; these become confirmed
  bookings and lead assignments. Explicit `scheduled_dates` take precedence; legacy multi-day spans
  expand consecutively from the UK scheduled date. AM/PM/full-day slots are preserved, with nominal
  capacity minutes of 240/240/480 per occupied day. Overlapping places are skipped and reported, as
  are bookings whose last day is before the cutover day (history stays in the old app), bookings on a
  draft quote and bookings on a job already past scheduling. Only an accepted booking with a day on
  or after the cutover day keeps a closed or expired quote open. A job is moved to scheduled only from an
  earlier stage.
  The separate V2 checkout tables, soft team plans and personal diary items are outside this mapping;
  reconcile those at cutover before approving the move.
- Skills use category slugs (or a linked SKU's category), plus contractor base and travel radius.
  Standing availability is stored without a new vouch and must be confirmed before it can be offered.
  Explicit typed dates are imported. Existing destination profiles and typed dates are preserved and reported
  for manual reconciliation. No contractor accreditation or payment authorisation is inferred.
- A quote with a paid deposit, neither finished nor refunded, is skipped whatever its day or booking
  state, with its unpaid invoices and accepted bookings, even when one of them would otherwise keep it
  in the move. A moved quote carries no deposit, so it would be asked for again, and an opening invoice
  would block the job's real one. The report names each held row and its state: a booking marked
  completed, else a day booked (a date chosen on the quote, or a day on an accepted booking), else no
  day booked. These rows stay in the old records.
- An unpaid invoice whose quote also has an invoice marked paid is skipped for manual
  reconciliation, with its balance in the skipped total, and does not by itself keep a closed or
  expired quote in the move. The old app made an invoice as a deposit was paid and could make another
  later; paying the later one left the first unpaid.
- Other issued sent/overdue invoices import their **unpaid balance only**, as a new numbered opening invoice,
  with a debit to accounts receivable and credit to opening owner equity through `postEntry`. The old
  invoice remains the original tax document. Deposits already received are not charged again. The
  opening invoice carries no new VAT charge or CIS determination; these must be reconciled by the
  accountant against the previous books before launch. Receiving payment clears the receivable
  rather than recording the sale a second time, and a refund of it reverses the opening equity. The
  source invoice number stays in the source books; the report joins old ids to the migration outcome.
- A source status of sent or overdue is not proof the customer received the invoice: the old app
  marked it so when a send was refused or failed, and created some with no send at all. Every opening
  invoice is presented at the cutover instant and falls due 14 days after the cutover day
  (`BALANCE_DUE_DAYS`), or on the source due date where that is later. It has no payment link, so it
  is in Ben's balance exceptions from cutover as `no_payment_link`. The importer sends nothing. After
  reviewing the import, run the payment-link step below or use **Opening invoices → Review unpaid
  invoices → Send payment link** on Ben's desk for one invoice.

The founder must approve the final freeze/switchover and authorise production access, and obtain the
accountant's opening balance/VAT reconciliation. The appointed operator reviews already sent prices,
resolves mapping exceptions, reissues links and arranges contractor availability confirmation. This
lane installs no provider keys and changes no infrastructure.

## Opening invoice payment links

After the import and before handing collection to the desk, call the authenticated operator endpoint
`POST /v1/desk/opening-invoices/payment-links` with `{"dryRun":true}`. Use the same business header
and bearer authentication as other desk routes. The response lists invoice and job ids, outstanding
pence, planned channels and an outcome; it contains no customer contact details. Preview requests
neither a provider payment nor a message, and writes nothing. An operator with `approvals.decide`
may run it; Stripe and outbound providers must be configured.

Review that list, then repeat with `{"dryRun":false}` for the one-off cutover pass. For a single
invoice, include `"invoiceId":"<destination invoice uuid>"` in either request. Ben's desk uses these
same preview and single-invoice actions. Customers with a **live marketing or all-contact withdrawal**
are listed as `opted_out`; no payment request or customer notice is made for them. Handle collection
with the operator. This stricter cutover suppression also applies to their later reminders; ordinary
job-completion invoices retain their existing delivery rules. Call-only preferences do not suppress
these payment links or text/email notices.

The step recognises opening invoices by their importer event, uses the money package's existing
balance payment request and stable provider key, and stores the provider reference and
`balancePayUrl`. It does not change the ledger, job stage or invoice amount, and requires no
completion photos. The old invoice remains the tax document. The first request names the balance,
its due date, the payment link and the opening invoice's number, and says the balance is what is
left after the payments on record. It states no paid amount and no VAT figure: the opening invoice
records neither, and they stay on the old invoice (`openingInvoiceBody`). It updates the balance
presentation instant to link creation and moves the due date to 14 days after it, keeping a later date
(`openingBalanceDueOn`), so the first request Handy OS sends never reads as overdue. It records its
typed event in that transaction and queues the normal days 7, 14, 21 and 30 from that instant. Day
30 sends nothing. `no_payment_link` clears immediately. If no contact
channel is available, notice planning raises `undelivered` immediately, including on later reminders;
failed delivery can also raise it through the normal outbound path. An unpaid linked opening invoice
whose reminders are suppressed by one of these withdrawals is on the operator's list from day 7 as
`do_not_contact`.

A partial pass is safe to retry. Existing links are never requested again and reminder dedupe keys
prevent a second cadence. Retrying an already linked invoice retries initial delivery with the same
outbound keys without another provider attempt. Preview lists existing links as `already_linked`.
Both preview and collection reports flag `pendingNotice` for pending or unknown initial notices,
reminders and fallbacks. Ben should check the collection report and the
[delivery recovery cards](comms-recovery.md#delivery-uncertainty-and-reconciliation) after the run.
Paid or void invoices are `nothing_due`. The outbound adapter checks
opt-outs again before each channel and fallback; reminders recheck current opt-outs and payments.
Tests use fake providers and embedded databases, with at most two workers; no live payment or
customer message is needed to validate this step.

### Switch-over dry-run checklist

The evidence so far uses fake providers only. These six live scenarios remain unverified and must
be checked during the authorised switch-over dry run:

- [ ] Preview an imported unpaid invoice, create its payment link, retry without duplication, and
      confirm customer payment clears the opening receivable without recording another sale.
- [ ] Confirm the first request falls due 14 days after link creation, or on a later source due date,
      and that reminders follow days 7, 14 and 21 from link creation.
- [ ] Record STOP and confirm opening collection, reminders and delayed fallback stay suppressed.
- [ ] Confirm an invoice without contact channels remains visible to Ben as `undelivered` after
      collection and reminders.
- [ ] Confirm pending and unknown initial, reminder and fallback notices are flagged in both preview
      and collection reports without redelivery; check the collection report and delivery recovery cards.
- [ ] Confirm Ben sees the opening-invoice controls and unauthorised users cannot invoke collection.

## Source classification and test provenance

The mapping was authored from a read-only inspection of `shared/schema.ts` and the booking engine in
`handyservices-app` at commit `7efed659009e6d181852a2ecc3658931e847d440`. No source file was copied.
The schema includes example personal names, contact/address fields, message/evidence text, photos,
credentials and bearer-token fields. Those examples and standalone credential/media/message fields were omitted
from the field allowlist and this document. Only duration is interpreted from quote-line JSON. Necessary contact details remain only runtime inputs to
the destination's erasable party rows, never event payloads. The synthetic source test uses an independent synthetic SQL schema with relevant
columns from that schema and invents every row, using `.invalid` email addresses and Ofcom drama
numbers. Tests use embedded Postgres for both databases and never connect to the old database.

## Approved pay at import

The importer creates approved versions for non-draft source quotes. Supply
the required `--agreed-labour-shares` option as the path to a UTF-8 JSON file mapping source quote ids to their
reconciled whole labour-share percentages (0–100) from the old system's agreed pay. It is
included in the preview fingerprint. The CLI rejects malformed files or any share outside
that whole-percentage range before connecting. An approved quote without a mapping
is skipped for manual reconciliation; the destination's current share is never
substituted. These shares are persisted in the approval snapshot, including on
reruns, which leave existing versions untouched.
