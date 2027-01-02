# @handy-os/quoting

The pricing engine, the estimator, quote versions and quote links. This package owns the one price
writer.

## The rules

- **The engine sets the price.** Only Ben types one, on a job of [his own quote](#bens-manual-quote),
  and never one under the floor. The engine's request has no field for a price,
  an edit that carries one is refused before anything else is read, and no table has a column a
  typed price could go in through the normal quote commands. The cutover-only
  `recordImportedQuote` preserves the old app's charged price as version 1 through the same writer;
  it does not reprice it, and an operator stands behind a price already sent.
- **Engine pricing.** `price(request, { settings, skuLookup, llm })` in `src/engine.ts`. It reads nothing
  and writes nothing: the settings, the price list and the model are handed to it. `reprice` is the
  same arithmetic for an engine quote a person has edited; it takes no model, so it cannot call one.
  Agent quotes use the [quote-agent pricing contract](#the-quote-agents-draft-wp5).
- **One price writer.** A price is stored only by `src/price-writer.ts`. The lint refuses a write to
  `quote_versions`, `quote_lines` or `quote_line_materials` from any other file, and the database
  refuses a quote row written without its event.
- **One price step.** A total £1 to £5 over a £50 step is shown £1 under it, off labour, never below the
  contribution floor: `steppedCharge` in `src/choice-charge.ts` applies it once over the final lines, and
  `shownPrice` gives the same figure to the preview, the desk and the £300 call offer.
- **One SKU table, one vocabulary.** `skus` holds services (a list price) and materials (a list
  cost). Every line, SKU and reference rate is in one of the `JOB_CATEGORIES`: the 23 trades the old app priced, the four added with the sub-categories (27 in all), and `other`.
- **Materials come from the price list, or from photo-backed costs.** A price-list material is a row
  of `skus`; the engine adds its margin. Off-list materials follow
  [the proof rules below](#the-handymans-envelope).
- **The estimator never prices.** Its output has no price field and its belt refuses a submission
  that carries one, in a field or in words.
- **Scope and price changes create a version.** A change of time, materials or lines is a new
  priced version, which supersedes the old one. Flex date refreshes update the version's date
  options through the [WP5 contract](#the-quote-agents-draft-wp5). A service option the customer
  chooses is their answer, not a change of the work: it is added to the approved version as an
  accepted line (see [the service options](#the-service-options)).

For jobs in `enquiry`, `scoping`, `quoted` or `accepted`, `reviewQuoteScope` records a sourced scope
amendment once, advances `jobs.scopeVersion` and closes open checkouts through the existing
invalidation path. In other stages it returns the historical version references without changing
scope or checkouts. A `pendingOnly` review preserves
the scope version and checkout when a current approved version exists, even alongside draft,
offered or held versions; it also leaves the version unchanged when no current unapproved version
needs invalidation. Otherwise it invalidates the unapproved scope through the same path.
The unresolved material-review fence still withholds consequential actions until the named owner
disposes of the review; confirmation of unchanged work can restore the approved quote's eligibility.
The desk's quoting lane stops only while a scope-review held item remains open. Releasing that
item allows later quote requests to reach quoting again, subject to the other quote guards;
`scopeReviewTurnId` remains historical source evidence rather than an outstanding-review flag.
The release-and-requote regression is in [quoting-specialist.test.ts](../agents/src/quoting-specialist.test.ts).
Scope review preserves approved amounts and every historical version. Current reads, new approvals, draft
handoff and link delivery require matching scope; an earlier successful send still returns its
actual receipt. Estimation/pricing captures the
scope version before model work and rejects an obsolete result at commit. The worker composes its
input/ownership guard with the queue lane's claim guard, keeping both independent of business keys.
The [real writer regressions](../../apps/worker/src/quote-draft.test.ts) exercise correction,
replacement, withdrawal, version history and late results; [price-writer checks](src/price-writer.test.ts)
cover approved history and retry receipts.

`scopeReviewLineTitles` reads only titles from the named job/quote's current scope versions for the
desk's quantity comparison. Pending input still fences actions; this review evidence reader does not
hide the work being reviewed or return prices to a model.

This change adds optional fields to the existing case JSON and no schema migration or feature flag.
Deploy it with the related queue fencing/recovery changes only after their migrations and worker
drain requirements are met. A rollback must drain workers first; the additional JSON fields and
scope versions can remain, but older code does not provide the currentness checks. No deployment is
performed by these tests. Revised scope remains a human review step; this adds no general query or
booking capability.

## From a scoped job to an approved quote

Only Handy's AI or Ben prices a quote. The flow below describes the operator's price checks. The [catalogue auto-send guide](../../docs/sku-auto-send.md)
owns the gated alternative, its fixed offers, delivery rechecks and review evidence.

```
draftQuoteFromIntake      scoped lines -> estimator -> engine -> version 1, status draft
approveOrEditQuote        the operator approves it or changes the inputs; the handyman approves nothing
priceFoundWorkWithin      extra work found on site: Handy's or Ben's price, held to be checked or sent
decideHeldQuote           the operator approves or declines a held version
acceptOfferedQuote        the customer accepts extra work found on site, or Ben's redraft of an accepted
                          quote whose work changed; it replaces the quote that stood
redraftAcceptedQuote      Ben's typed redraft of an accepted quote whose work changed, offered beside it
declineOfferedQuote       the customer declines extra work; the quote that stood is untouched
withdrawOfferWithin       extra work nobody answered is closed when the job is finished
reissueQuote              a lapsed quote issued again: once at five per cent more, once renewed
```

The model is called between two transactions, never inside one. If the estimator fails, the job
still gets a draft: every line priced from the reference rate and flagged, with the failure as the
reason.

Internal intake `reviewNote` metadata survives estimation and both draft writers as the
handyman's `checkThis` / `checkReason` review flag. It is kept out of quote-agent generation and
customer-facing title, detail, assumptions and exclusions. Proved by
[writer tests](src/price-writer.test.ts), [worker draft tests](../../apps/worker/src/quote-draft.test.ts)
and [customer quote tests](../../apps/api/src/quote-choice.test.ts).

## Ben's manual quote

Ben makes or changes a quote on the [desk's quote card](../../apps/web/README.md), for a customer's
job that is open and not yet accepted: one with no quote, one Handy drafted and one already sent.
Handymen cannot. For someone who has not written in, or a past customer with nothing left to quote,
Ben first [starts a job from the desk](../desk/README.md#a-quote-started-from-the-desk); the first
price names an untitled job after its lines, so the message does not call it a new enquiry. Its
quote goes as any other: the approved quote message on WhatsApp where they have never written, or
the approved quote-ready text where WhatsApp cannot deliver. A quote is a list of jobs
(`ManualQuoteRequest`), each with the words the customer reads, a kind of work, a time, parts from
the price list or typed with their cost, what is included, what the price assumes and what is not. A
typed part is shown to the customer as an estimate, and no words may carry an amount of money. A
receipt part the standing quote holds is kept.

The jobs are priced the way Handy's drafts are, from the same price card, so the same work, time and
parts make the same price and the customer's page offers the same date choices. No estimator or
model is called. `priceManualQuote` writes the version inside a savepoint it then undoes, so what Ben
checks is what a send stores and checking writes nothing.

Ben may type a price on a job. It holds for that job when he adds or removes others or the date
choice changes, beside Handy's own price for it. It is accepted while the whole quote still clears
the [final contribution floor](#final-contribution-floor) on every date choice and either-or pick, and
the price is at least Handy's or the job clears the floor sold alone. Anything lower cannot be sent,
and the card is told the least whole pounds that can. Nothing else lets a person set a customer price.

`startManualQuote` requires operator authority and the key of the price he checked. It prices again
under the current settings and price list; a different price or scope, or a message from the customer
since the check, needs a fresh check. It locks
the job, writes the next version through the one price writer with typed events, supersedes what
stood, and sends it as Handy's own price at the same quote link, on a job a handyman holds or not
(under customer picks, below). Sending the same quote again creates nothing. It waits instead of
going while no handyman fits the job (`nobody_to_offer`, sent by the
[quote watch](../orchestration/README.md#a-quote-never-sent) once one fits, or once Ben places it). It cannot be
sent while a message from the customer is still being read (`message_waiting`), a change of the work
waits for Ben's decision (`change_held`), a message is not yet put on a job (`which_job`) or the
customer has no phone number or email address (`no_address`). A send tries the message at once and
answers whether it went, with the gate's reason where it refused it; the queue's own copy waits
`QUOTE_LINK_RETRY_DELAY_MS`. Sending the same quote again makes a fresh try past earlier refusals
(`sendQuoteLinkAgain`, up to `QUOTE_LINK_PRESSED_SLOTS` keyed tries). Where a person has taken the
customer's conversation over, the quote goes as that operator's own message (`desk.human_reply`) in
the words the card showed, not composed. The gate's rules for a person's message then apply: outside
the WhatsApp window the approved `quote_ready_link` template goes, except to a landlord, who gets the
template their [tenant's repair](#a-tenants-repair) names where it is configured. A text is the
approved quote-ready words whoever sends them, on the same reason to text as the system's quote link: a
refused number or one that texts in; a person's own free messages are never texted by this. A message of the customer's
that arrived since the price was made stops a send, which answers why it waits; the quote then goes by
itself once the message is read, still past earlier refusals where a person sent it again. A live Feed
post follows the work quoted. The headline
and explanation of the standing quote are kept while its jobs are the same, unless the request
carries Handy's words for these jobs ([below](#handy-drafts-it-for-ben)).

Emergency communication follows the [product policy](../../docs/desk-rulebook.md#notification-and-message-tone). When Ben prices one, **Price as an
emergency** prices every line's labour at the business's published emergency attendance rate
(`quoting.emergency_rate`: an hourly rate and a job-level minimum). There is no default:
until the business configures its rate, preview and send refuse with “Set the emergency attendance
rate in settings first”, and the card offers no emergency price. An emergency has no date choices and
takes no typed price. Category guardrails do not
change emergency labour. Every edit, including added lines, uses the recorded `pricing.emergencyRate`;
the job minimum is recorded by line in `pricing.emergencyMinimum`, never inferred from other
adjustments or included in a line's scalable rate. Reissues preserve this record separately from
their uplift; edits credit only its unused balance. Customer line selection
reconciles the minimum against the lines kept; extra work credits any top-up already charged before
adding more labour, so the minimum is charged once.

A [tenant's repair](#a-tenants-repair) Ben quotes is the landlord's: preview and send hand it over
first, so his check names the landlord and shows their message, and a message from the tenant since
the check needs a fresh one too. Until the tenant has given days the quote is saved and waits
(`tenant_days`), then goes by itself.

Proved by `ben-manual-quote-to-deposit` in `packages/evals/v1`, played through production API routes
in `apps/api/src/manual-quote.test.ts`.

### Handy drafts it for Ben

Where the customer's side has sent a message or call, or the desk has scoped the job, an empty quote
offers **Handy drafts it** beside typing the jobs. Handy also fills in a job Ben types: the time, the
kind of work, parts and steps, one job for each piece of work in what he typed or pasted. Both come
from the [quote agent](../agents/README.md#the-quote-agent-wp5) through
[orchestration](../orchestration/README.md#a-draft-ben-asks-for), and neither writes anything: no
quote version, no change to the job and no message. `manualDraftOf` turns the drafted lines into jobs
of the manual quote, and `assertManualDraftAllowed` holds the draft to the same operator authority
and open job as a send. Ben changes any of it, and it is priced and sent only as above.

So that Ben's preview of an unchanged draft makes the price Handy's own draft would, a job carries
what the drafted line was priced from beyond its time and parts: a count (`unitCount`), time on
extras (`extraMinutes`) and, for an either-or option, the job it is the other choice for
(`insteadOf`; each option goes with one other job, takes no typed price and is left off an
emergency). Choosing another kind of work drops the count and the extras. The request carries Handy's
headline, top line and summary as `words`, which stand only while the jobs are the ones they were
written for.

## Final contribution floor

Every draft and proposed revision records its final economics; new offers below the floor stay held for the desk.
Customer choice preview and checkout recheck the kept work after date-tier pricing, route charges,
service options, gifts and payment discounts. Contribution must be at least £20 **and** 20% of
positive net sales. `domain/checkContribution` compares exact integers; `money/contributionSales`
uses the VAT actually due on the planned receipts, including FRS rounding for deposit and balance.
Costs include agreed contractor pay (including receipt reimbursements and route pay), price-list
materials once, additional travel, card fees and reserve. Contractor VAT follows money's payout
cost treatment: recoverable VAT and CIS withholding are never mistaken for cost reductions. An absent
contractor tax profile is costed as the cost assumptions say (`unprofiledHandymanVat`: not VAT
registered by default, the founder's decision of 14 Nov 2026; `registered` restores the upper
bound), and is recorded as unknown in the basis beside those assumptions. A recorded profile wins.
Customer discounts never reduce agreed pay. Gift pay uses the shared `giftPayOf` rule: recorded
hourly pay and gift minutes for rate-card quotes, or the labour share for share quotes, scaled by
the gift's pay basis points. Paid-job revisions carry the existing gift and committed route pay
once. They model existing receipts plus the remaining invoice balance, retaining invoice fees and
lines staff added by hand, leaving off each quote line's part staff took off by hand (known by its
quote line's key), and applying no second pay-in-full discount or new date-tier choice. The first
revision after the checkout prices each agreed line as the invoice charges it, in the quote's order,
and a part taken off is charged nothing there. A revision that comes to less
than was received (work taken off a paid job) is forecast as if the difference were handed back:
VAT only on what is kept, by convention counting the latest receipts as the ones returned, while
card fees stay on every receipt taken. The forecast posts nothing. Accepting such a revision is
refused below what was paid (`below_paid`, money), and a refund is Ben's, with its VAT reversed in
proportion by money.

`quoting.cost_assumptions`, changed through `setCostAssumptions`, defaults to version 2. No screen
calls that setter: on a deployed business it is run by the operator program's `setting-set`
([docs/deploy.md](../../docs/deploy.md#the-operator-program)). The defaults are
1.5% plus 20p per actual card charge, £0 additional travel beyond agreed pay/route, and a 0% reserve
(of retained net sales), with an unprofiled handyman costed as not VAT registered. These defaults were approved on 4 November 2026 and **await accountant
review**. An absent settings row uses those approved defaults; an invalid stored configuration refuses the
price. Each basis stores the full assumptions, VAT treatment, accounting version, charges and costs;
`quoting.contribution` spans expose the version and result: one span for a single check, and one
for a whole pricing pass, counting its checks and failed checks and carrying any discount limits.
Checkout stores its recheck through the one price writer with `quote.economics_checked`.

Before issue, an infeasible discount falls back to the standard price, with the reason recorded in
`economics.discountLimits` or the replayable `economics_discount_limit` factor. An issued price is
never raised to meet the floor. Grandfathering honors the exact offered or accepted scope and gift,
including an unchanged open checkout's recorded payment choice and charged lines. A different
partial scope, added service option or new gift must pass its own recheck. Honored commitments
still have contribution calculated, stored and traced; a shortfall raises a desk notice while
the customer flow continues. A frozen re-timing with no newly priced work keeps
its advertised tier and payment prices. New revision and extra-work prices must pass before issue;
an invalid new proposal is stored held, and the prior agreed quote keeps standing.
A configured base that fails, or an invalid cost configuration on a new offer, stays unsent and raises `held/quote_economics` on the desk, including when the refused command rolls back.
Ben cannot waive the floor for new money. A committed quote with an invalid cost configuration uses
the approved default as an explicitly labelled, failing forecast and raises a notice. The default
price card and pay tiers (`DEFAULT_PRICE_CARD`, `DEFAULT_PAY_TIERS`) are the old app's EVE hourly
rates and EVE pay, with the founder's decisions of 14 Nov 2026 (a £95 minimum charge, £102 for
minor plumbing and electrical, published Flex and Relax depths, and an unprofiled handyman costed
as not VAT registered) and of November 2026 (a £120 minimum for a TV mount). Every standard price then clears the floor, but **not every discount
does**: with the handyman not VAT registered 281 of 5,760 cases tested fall short, nearly all Flex
and Relax on skilled and specialist work, which the gate withdraws. With him on record as VAT
registered 724 fall short, and minor plumbing and electrical are held on the Flat Rate Scheme.
`src/default-pricing.test.ts` records the real pass and fail map in
`src/default-pricing.fail-map.json` and fails when the result moves; the levers that would let the
figures stand are the founder's to choose
([docs/eve-pricing-research.md](../../docs/eve-pricing-research.md)).
Synthetic journey fixtures use a distinct, viable pay card rather than bypassing the gate.

Operator or customer decline, and terminal withdrawal of unanswered extra work, resolve only the
closing proposal's version-keyed economics exception. Notices for other versions or still-active
commitments remain open. The terminal-path regressions are in `src/price-writer.test.ts`.

Behavior is covered by `economics.test.ts`, the economic issue-gate tests in `agent-quote.test.ts`,
and the preview/checkout cost-change regression in `apps/api/src/quote-choice.test.ts`.

## The handyman's envelope

No handyman approves, edits, sends back or previews a quote: `approveOrEditQuote` takes the
operator, and refuses him. What he does with [extra work found on site](#extra-work-found-on-site)
is describe it and send on Handy's price. Rates are never in an edit: a body with a price in it is refused
before anything else is read. Approval records `approved_by`; the database refuses an approved version
without one. The job's lead reads the work, his pay and the rates it is priced at
(`HandymanQuoteView.rates`, read by `profileRates`), and no customer price. Versions with
`pricing.payRateCard` show his recorded hourly pay rate and the materials markup from the recorded
price card. Older versions use their recorded rate card, or the reference engine and business
settings, with VAT and the applicable labour share converted through `handymanPayOf`. A £42 customer
hourly rate at 20% VAT and 70% share shows £25.00 pay (proved by `rates.test.ts`).

The operator's edit may change a line's time and materials, add a piece of work or a service from the
catalogue, remove a line, and reword assumptions and what is not included. What the operator approves
is approved wherever it sits within the time envelope, subject to the
[final contribution floor](#final-contribution-floor). A `held` version is one nothing sends, with the
reasons on it, while the version that stood goes on standing. `listHeldQuoteVersions` is the
operator's list.

## Extra work found on site

The handyman gives no time, parts or price: `priceFoundWorkWithin` (`src/price-writer.ts`) takes new
lines and the keys of agreed lines to take off, from Handy's quote agent or from Ben, and prices them
on the quote that stands, with the quote's other lines untouched. A changed line is a new one beside
the removal of the one it redoes, and a job keeps at least one line. Handy's price is approved by the system
(`agent:extra-work`); `offerFoundWorkWithin` offers it when the handyman sends it on, which needs
permission to report progress on the job, not to approve quotes. Ben's price is approved in his own
name and offered at once. An `offered` version replaces nothing until the customer accepts it.

`foundWorkReviewReasons` (`src/review.ts`) reads the [big or complex checks](#big-or-complex-prices)
on the extra's own lines. A price they hold, or one below the profit floor, is `held` and goes to Ben.
[A receipt above the quoted parts](#the-quote-agents-draft-wp5) is priced from the receipt, approved
by the system in the same way, and put to the customer. The job's side, with what the handyman and Ben
see, is `packages/orchestration`.

Answered lines retain their answers and agreed charge, including the paid date-tier discount,
through the shared version-building boundary. Answered lines cannot be edited, removed or have their
materials changed, except that found work may take one off, credited at its agreed charge; extra work
is added as new lines. Declined work stays outside the total,
invoice, pay and tasks; only new work is priced. Accepting the offer accepts its new lines.
Proved by `apps/api/src/quote-choice.test.ts` and `src/decide-quote-lines.test.ts` (PRD 20–21).

Customer picks (21 Nov 2026): a scoped draft on a job nobody holds is approved by the system in the
same transaction (`approveForPicks`, approver `agent:picks`, recorded as `pricing.picksSend`, which the
database's `quote_versions_approver_check` requires) and its price link is queued (`quote.send_link`),
except for an agent draft [awaiting customer answers](#the-quote-agents-draft-wp5). A held draft
(outside the envelope) waits for Ben. A draft under the [final contribution floor](#final-contribution-floor)
stays a draft for its `quote_economics` card, on a job held or not, and Ben placing the job with a
handyman does not send it. When no vetted handyman covers the job's trades,
accreditations and area (`eligibleForJob` in `@handy-os/scheduling`, the same reading customer picks
matches by) the draft stands unsent with no card, so no customer is sent a page nobody can be booked
from. The [quote watch](../orchestration/README.md#a-quote-never-sent) takes a standing draft back to
AI approval (`priceDraft`) and puts on Ben's queue only one nothing will move; `declineUnsentQuote`
is how he closes one. A draft on a job a handyman already holds goes out the same way; nobody asks
them. A price already agreed below the contribution floor is honoured and recorded
(`quote.below_floor_honoured`) as a line in the founder's week, with no card. Proved by
`src/picks.test.ts`, `src/agent-quote.test.ts` (under the floor), `apps/api/src/unsent-quotes.test.ts`
and `apps/api/src/picks-journeys.test.ts` (nobody vetted, nobody fits, placed under the floor).

On approval, by Handy, Ben or the [catalogue gate](../../docs/sku-auto-send.md), `deliverApprovedQuote` attempts to send the
quote link through the outbound gate. A failed or blocked send leaves the approval intact.
`quoteLinkWasSent` reads the gate's `sent` or `delivered` record for that version's link;
approval alone is not evidence of a send. For the resulting review messages and Work groups, see
[the web app README](../../apps/web/README.md).
Every time that moved is recorded on `estimate_adjustments`, against the line's category.

Once the link has gone, its job moves from enquiry or scoping to quoted (`system:quote`), and stays
there until the customer accepts; a job she has already paid for is never moved back, though the
queued send of its link runs after. Jobs sent a link before this move existed are moved by the
deploy's migrate step (`backfillQuotedStages`, run for each business), and a second run moves
nothing. Proved by `src/price-writer.test.ts` ("the job’s stage once its quote has gone").

The floor and the ceiling the engine held each line to are stored on the line, so the price can be
audited from the rows. The step table, the step cap and his proposed labour share are settings. His
share is taken of the labour net of VAT: the VAT is Handy's as the seller. A receipt is added in full on top.
For the share preserved at approval and used for payment, see
[the money guide](../money/README.md#the-balance-invoice).

## A tenant's repair

Before a repair at a rented home is priced, `handRepairToLandlord` (`@handy-os/identity`) makes the
landlord the job's customer and keeps the tenant in `jobs.tenant_party_id`. It does so only for a tenant
who has written or rung from their own number, and only before a price has been approved; a repair
handed over and then moved to another home they rent goes to that home's landlord on the same terms.
While nothing is paid, the tenant must still rent the home from that landlord (`repairLandlordStands`):
otherwise no link is sent (Ben has it), the gate carries none, the page names no home and shows no
photos, and no deposit is taken: a payment tried after the price went is answered with "we will be in
touch" and gives Ben the card. Money and the
quote link go to the customer; the visit, its calls and its messages go to the tenant
(`jobContactPartyId` in `@handy-os/db`). The gate refuses any system message with a price or a quote link
to the tenant.

- The link waits until the tenant has said which days they are in (`recordTenantDays`, `src/tenant-quote.ts`).
  The desk asks for them on its own turn; where the
  [quote watch](../orchestration/README.md#a-quote-never-sent) approves a price that waits on them, it
  asks the tenant once (`TENANT_DAYS_ASK_LINE`). The page offers only those days and parts of days, with
  no tiers and no sale for Handy to pick the day, and a booked visit moves only to another of them. When
  none can be booked, Ben has a card. The one exception is an emergency within a landlord
  plan's emergency limit: it waits for no tenant day, is booked with the first handyman free, the
  landlord is sent the link with the booked notice, and its visit can move to any day.
- The page names the home and shows the tenant's photos of the job.
- A landlord who writes back while a price waits is answered by Handy from that repair's quote
  (`repairsAwaitingLandlord`); a change to the work, another day and anything about the tenant are
  flagged to Ben. While a price is still chased and they give no other place's postcode
  (`answersRepairPrice`), their message raises no call task and code drives no scoping of it. Once its
  reminders are over or its price lock has lapsed, it is rung and scoped like any enquiry.
- The photo report and tenant liaison come with it, so the page does not sell them.
- WhatsApp inside the landlord's window and email carry fixed words naming the home and the days.
  Outside the window the landlord gets their own template, `landlord_repair_price_v1`: their tenant's
  home, the job and the days, with a **See the price** button to their link. Meta approved it as
  utility on 5 Dec 2026, and production's `comms.approved_templates` holds it. A map without it sends
  them the customer's quote-ready template with the home as its job, and a text carries those
  quote-ready words too.
- Only the landlord can confirm the finished work, so when the handyman finishes they are sent the
  link once (`packages/orchestration/src/landlord-notice.ts`).
- A landlord who has not answered is reminded two hours after the price went and the next morning
  (`apps/worker/src/landlord-reminder.ts`), then leads Ben's list to ring.

Proved by `apps/worker/src/tenant-repair.test.ts` and `apps/api/src/tenant-repair-booking.test.ts`.

## Tenant liaison and the tenant's day picker

Moved from the AGENTS.md product paragraph on 28 Dec 2026 (the AGENTS.md text was the only copy).

- Tenant liaison is the tenant's day picker (see below), sold as an extra on a landlord's own job at a home on their record and nowhere else: free on a home of their running plan and on their first paid job, £25 after, recorded in the price factors, and where nobody is on record at the home the landlord names the tenant at checkout and a tenancy is recorded.
- A landlord paying a tenant's repair, or their own job at a let home, with the card on their plan may leave the day to the tenant: the first weekday three days ahead is booked, the tenant is sent a link with no price (`/pick-a-day/:token`, see [the API's README](../../apps/api/README.md)), and may move it to any open weekday free for three days, after which the named day stands.

## Big or complex prices

Ruling 159 named the jobs a person looked at before the link went: Handy's own price for a big or
complex job, and any price for a tenant's own home. Big or complex prices now go like any other, priced
and sent by the system, until there is a plan for handing them to a person (the founder, December 2026).
A tenant's repair becomes the [landlord's](#a-tenants-repair) before it is priced, or, for a draft
already standing, before AI approval judges it. A price at a tenant's home that could not become the
landlord's still waits for Ben: tenants never pay.
`reviewReasons` in
[`@handy-os/domain`](../domain/README.md#what-makes-a-price-big-or-complex-srcreview-holdts) is still
the rule for what is big or complex; `quoteReviewReasons` (`src/review.ts`) reads the draft and its
job for it. Size alone is no reason: the £500 money line (the `quoting.review_line_pence` setting) was
removed on the captain's word. A draft with an either-or pair is read with every pick the customer may keep. Extra work found on site
is still checked by Ben.

A big or complex price still held for its check from before (`pricing.review`, with no release):

- is passed by the system as it is next priced or by the quote watch (`endReviewHold`), which closes
  its `quote_review` card and names no person as having released it;
- until then can be passed by Ben (`releaseHeldPrice`) or changed (`reviseHeldPrice`), which writes a
  new draft and holds that one so he reads its price before he sends it.

`passUnheldPrice` records Ben as the check when he sends a
[quote left unsent](../orchestration/README.md#a-quote-never-sent) that is big or complex. A price he
released or passed counts as checked by a person for a customer who asks who priced it
(`quotePricedBy`).

`keepAnEyeOf` reads which open jobs carry Ben's keep-an-eye badge: **big** (only on a price held under the removed money line),
**complex** (any other reason but a tenant's home) or **commercial** (a tenant's home, a landlord,
a managing agent or business premises as the desk reads the job's place, or a company the customer
has named). It holds nothing and notifies nobody (ruling 251).

Proved by `src/review.test.ts` and `apps/api/src/held-price.test.ts`.

## The quote agent's draft (WP5)

A scoped job's draft is the quote agent's (`packages/agents/src/quoting/quote-agent.ts`) unless
the business's `quoting.drafter` setting is `engine` (the quote agent is the default, call C4a of
22 Oct 2026). The agent proposes, per line, the category, time, materials, assumptions, exclusions
and scope steps, and for the quote its open questions, headline, one-line summary and explanation.
This package prices them and stores them; no model is in the price.

```
draftAgentQuote           the agent's lines -> Handy's price card and the price factors -> a draft version, or a redraft that supersedes
```

- **Priced at Handy's price card, through the price factors.** The customer's price is the same
  whoever does the work (call C5a). Each line costs its minutes at the card's rate for its category,
  plus each price-list material at cost with the card's markup, then the business's rules run in a
  fixed order, and the job is topped up to the card's minimum charge.
  - The card is the `quoting.price_card` setting (`DEFAULT_PRICE_CARD` when unset): versioned, an
    hourly rate and a minimum per category, and a per-area hook that is off. A stored card is read
    as it was saved, so a new default minimum reaches it only when the founder saves it in settings
    (`tvMountMinimumPence` for TV mounting).
  - A line can record minutes of extras (a TV mount's cable work). The category floor holds the
    rest of its time and the extras are charged on top at its rate. An edit of the quote keeps the
    recorded minutes while the line keeps its category, up to the line's new time. Proved by
    `src/agent-quote.test.ts`.
  - The category floor is version 2: one minimum for the whole visit, the highest of its tasks'
    category minimums, held against all their labour and any shortfall shared over the tasks.
    Version 1 (each task at its own minimum) is kept so a stored basis replays; a stored
    `quoting.price_factors` row that names `category_floor` version 1 keeps pricing new quotes at 1
    until that row is rewritten at 2 (no founder screen writes it; only code does). The quote agent is shown past quotes' descriptions and
    materials but never their times.
  - The rules are `quoting.price_factors` over `DEFAULT_PRICE_FACTORS`: the category floor, the
    time block (4 hours on site 5% off labour, 8 hours 10%) and whole pounds are on; the legacy
    hourly revenue guard (`minimum_margin`), the structural costs, the returning-customer cap, the
    account-terms hook and the tier-capacity hook are off. Flex and Relax are at their published
    10% and 15% off labour (the founder's decision of 14 Nov 2026). Switched on, the tier-capacity
    hook is Flex while thin (hos-day-packer-strategy): under 60% forward utilisation Flex is 15%
    off labour and Relax 20%, from there the published figures. Optional customer-type discounts and demand pricing are governed by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default).
  - The [final contribution floor](#final-contribution-floor) runs after these factors. The
    price-card adapter leaves `marginCheckPassed` false until that validator passes.
  - The arithmetic is `priceWithFactors` in `@handy-os/domain`. No model sees a figure.
  - The version keeps every rule as an entry of `pricing.factors` (name, version, stage, what it
    applies to, its inputs, its effect, its effect on each line, the version of the settings it ran
    at), the date tiers among them, and `pricing.factorBasis`, which prices it again
    (`replayPriceFactors`). A handyman's edit is priced on the same basis. Carried-forward amounts
    record the prior version and line key; reissue uplifts are separate adjustments, so replay
    reproduces the stored total. Per-line effects follow stored line order, including zero positions
    for declined lines.
  - His pay is never the price, and a version keeps the basis it was priced with (`payOf`). In
    order: the handyman's own card (his `contractor_rate_cards` row), else an hourly card the
    business has stored (`quoting.rate_card`), is `pricing.payRateCard`, and pays its hourly rate on
    the time kept. With neither, the pay tiers (`quoting.pay_tiers`, `DEFAULT_PAY_TIERS`, the old
    app's EVE pay) are `pricing.payTiers`: each line pays the larger of his trade tier's share of
    its labour price (45, 50 or 55%) and his tier's hourly floor (£16 to £28), and the job at least
    his tier's visit minimum (£40 to £60), in whole pounds (`tierPay` in `@handy-os/domain`,
    `payAtTiers`). The labour price is the line's before any customer discount, with its VAT, unless
    the setting's `shareOf` takes the VAT out. With the tiers switched off the default hourly card
    pays. A different assignee moves the pay basis, not the price. A version priced before the
    price card is still priced at its handyman's card, and pays his share of the labour.
  - Proved by `src/agent-quote.test.ts`, `src/price-factors.test.ts`, `src/rates.test.ts`,
    `packages/domain/src/price-factors.test.ts` and `packages/domain/src/pay-tiers.test.ts`.
  - The quote suite's totals (`packages/evals/fixtures/quote`) are this arithmetic, every rule off
    unless a fixture names its `price_factors`, verified in `tools/evals/agents.test.ts`.
- **Each line keeps its scope steps, and the draft its headline.** The steps are on
  `quote_lines.scope_steps` and carry through edits; the headline and one-line summary are the
  version's `messaging`, for the quote page. Proved by `src/price-factors.test.ts`.
- **Scoped metadata stays with each line.** Category, assumptions and exclusions reach generation and stored facts on first drafts and redrafts. Proved by `apps/worker/src/quote-agent-journeys.test.ts`.
- **A draft awaiting customer answers stays with the desk.** With `awaitingAnswers`,
  `draftAgentQuote` stores the version without sending it.
  The replacement draft after the answers can proceed through the usual notification path.
  The [worker lane](../../apps/worker/README.md#the-quote-agent-lane-wp5) owns the drafting and replay contract.
- **Nothing off the price list.** A material is cited as `sku:<code>`, and one that is not on the
  list is refused. Proved by `src/agent-quote.test.ts`.
- **Every line has a status.** A draft's lines are `proposed`. They become `approved_by_handyman`
  (a stored name) when the operator approves the version. Each human approval writes a `quote.line_status_set` event. Auto-authorized versions
  retain proposed lines until the customer answers; see the [auto-send guide](../../docs/sku-auto-send.md).
  Proved by `src/agent-quote.test.ts`.
- **The customer answers each line once (WP7).** `decideQuoteLines` takes the approved version's
  lines to `accepted`, or `declined` for the lines left out, each with its `quote.line_status_set`
  event, in the caller's transaction. Revisions preserve recorded answers; newly added lines can
  still be answered once. The same answers again write nothing; different ones, a line
  the quote does not have, or answers that keep nothing are refused (`QuoteLinesFixedError`). The
  handyman's pay (`payOf`) leaves a declined line out. The lines kept are priced as if they were
  the whole quote (`keptLinesPriced`, the founder's call of 22 Nov 2026): the version's price factor
  basis is replayed on them alone, so the time block (5% at 4 hours on site, 10% at 8) applies only
  while the jobs kept still qualify. The charge reads it, and `decideQuoteLines` writes each kept
  line's moved adjustment, and its labour where the visit minimum is shared differently over the
  lines kept, with a `quote.line_kept_repriced` event recording both. Nothing crossed, no basis, stored
  lines the basis does not price penny for penny, an own price, an emergency rate or an active
  commercial policy leave the stored prices as they are. What the lines kept cost at a tier is
  `keptTierPrice`: the tier's discount or premium on its recorded basis (see date tiers below), or its
  stored price when every line is kept. Emergency charges instead follow the recorded attendance
  rate and minimum described above. Proved by `src/decide-quote-lines.test.ts` and the journey
  `customer-accepts-two-of-three-lines-and-pays-deposit` (`packages/evals/v1`).
- **An either-or pair counts one line.** A draft line may name the line it stands in place of
  (`insteadOf`); one that names no line, an option or a line already paired is
  refused (`QuoteEditRejectedError`). Both rows share `quote_lines.either_or`, and the one not
  counted is `spare`: it is in no total, deposit, pay or task, and the database allows one counted
  row per pair. The version's views list counted lines in `lines` and the others in
  `alternatives`; the pay reads take `lines`.
  - `decideQuoteLines` takes the pair's pick from the declines: declining the counted line alone
    keeps the other, whose row is then counted, and records `quote.version_option_kept`; declining
    both is refused.
  - Every pick is priced from the version's basis and held to the contribution floor. A pick below it
    raises an alert for Ben but does not itself hold the draft for him. Ben's approval of a held
    version with such a pick is refused, so it needs an edit that makes the
    pick pass, or a redraft. Under customer picks the draft goes out as priced, as one with a counted
    price below the floor does.
  - An option is in the handyman's view of the quote, and no total or pay he is shown adds it. On the Feed it is a part after the
    line it would replace, until the customer keeps one of the two (`packages/orchestration/README.md`).
  - Where Ben's card names a line (out of bounds, a visit needed, a quote never sent) an option reads
    "Or: …". The unsent quote's card and the held price's card list each open one after the lines,
    with its price, and on the held card he may change its time or remove it. Proved by
    `apps/api/src/quote-choice.test.ts`, `apps/api/src/unsent-quotes.test.ts` and
    `apps/api/src/held-price.test.ts`.
  - A price edit keeps the pair. Extra work, and an edit once the customer has answered, leave the
    option not kept behind.
  - A quote with a pair takes no commercial pricing experiment (`either_or`).
  - A date's priced days fit the longer pick (`longestPickMinutes`), and so does a job's time until
    it is booked (`jobNeeds`' `longestMinutes` in `@handy-os/scheduling`, which also asks the skills
    of both options). Handy's price's days are for the pick the page shows, and the page reads them
    again when she picks the other. Proved by `apps/api/src/picks-kept-lines.test.ts` and
    `apps/api/src/instant-days-parity.test.ts`.
  - A reissue takes its step on each pick's own price, so the pick kept is the lapsed price of that
    pick, stepped.
  - Proved by `src/decide-quote-lines.test.ts`.
- **A new version says what changed.** Every version that supersedes another stores a `diff` against
  it, line by line (`diffQuoteVersions` in `@handy-os/domain`): lines added, removed and changed,
  with time, labour, materials and total.
  - A redraft that supersedes a draft carries that diff in version 2.
  - Queue retries name that source version, return the same successor, and cannot replace another predecessor.
  - A draft a handyman once sent back keeps his words (`quote_versions.clarification`), never in the
    event record.
  - Proved by `src/agent-quote.test.ts`.
- **The date tiers are priced here, not by a model.** `flex_options` on the version holds each tier
  of `flex-tiers.json` (or the business's `quoting.flex_tiers`). For each tier it stores:
  - its rule: who picks the day, the window, and how many days the customer may offer;
  - its total at the tier's discount, with an explicit `discountBasis`: new quotes use `labour`
    and show "−10% on labour" (`discountLabel`, call C6a), rounded to the pound when `roundToWholePounds` is enabled
    (a tier that takes nothing off keeps the full total), and the deposit on that total;
  - on a version priced with the tier-capacity hook on, the Flex and Relax discounts moved within
    their published bounds by the diary as the draft read it (Pick a Day never moves);
  - the days `suggest_slots` gave, with their route reason, whether VROOM measured them, and what
    the route measured (`addedDriveMinutes`, `jobsThatDay`). Pick a Day gets every day of its reach;
  - for Pick a Day, its published `routeBands` and each day's `band` (hos-day-packer-strategy; the
    captain's Q1 of 27 Oct 2026, "handyman keeps premium"). The published amounts and route
    thresholds belong to [`flex-tiers.json`](flex-tiers.json), with optional overrides owned by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default). The band is priced when the day is
    stored and held from then:
    set, retain and renewal writes merge every priced date into the version's `pricedBands`
    history, never replacing an existing band. A date that leaves the suggestions and returns
    keeps its original price (`bandedDays`). Once banded, the version stays banded even with no
    current suggestions, offering no Pick a Day date until suggestions return. The version records
    the bands as `pricing.factors` entry
    `date_route@v1`, moving nothing until a day is picked. A version whose days the route never
    measured offers Pick a Day as before (`routeBanded`). At checkout `recordDateRouteChoice` keeps
    the held day's band the booking charged on `pricing.dateRouteChosen` (event
    `quote.date_route_chosen`), refusing a nonzero charge that differs from the stored band.
    A choice charged no band, including emergency-rate work, clears any previous band record.
    The handyman keeps the charged band net of its VAT (`dateRoutePayPence`, `src/pay.ts`). With `routing.lone_visit_charge` on (floor `routing.lone_visit_floor_pence`, 7,500; off by default, and off while `allocation.strategy` is `as_built`), a date the handyman it is priced for has no other work on also carries a lift (`lonePence`, `src/lone-visit.ts`) inside its stored band, so the published band amounts are the fixed ones only for the other dates. The lift is set when a date is offered through `writeQuoteFlexDays` (a set, a renewal or a retention), never when a version is first drafted, and never on a commercially composed quote; a date already priced keeps the price it was shown. The floor is on his labour by the version's own pay rule, `workPayOfVersion` in `src/pay.ts`, the one reckoning money's `workOutPay` also uses, so the floor and agreed pay cannot differ. Every date priced as a lone date carries a stored marker (`loneDate`), lifted or not, a £0 band included, and every route reads that marker, never the surcharge. A welcome gift is not offered or accepted on any lone date (the captain's choice): the price answer and checkout refuse it as `gift_unavailable` (`GiftOnLoneDateError`), the calendar leaves that date off while a gift is selected, and a date that carries other work still takes the gift. A lifted date is also refused, whatever the version's status, when today's costs put its daytime charge under the contribution floor under either payment option: `refuseUnderFloorLoneDate` (`src/lone-floor.ts`) is the one decision the calendar (it leaves the date off), the exact price and checkout (each answers `needsConfirmation`) share, and it allows every date, stored lifts included, while the charge is off. Let us pick on an unnamed job carries the same possible top-up as a cost, for the offer only: `letUsPickCost` (`src/lone-visit.ts`) is the floor less the labour and gift of the kept lines by `workPayOfVersion`, with each chosen option as one line stored as the writer stores it (no allowance time, the highest kept VAT rate). The offer is one server decision, `letUsPickDecision` (`src/flexible-sale.ts`; `flexibleSaleAllowed` is its yes or no): the instant page, `/picks`, the desk and the lead agent read it with the gift and options chosen, and the browser never vetoes a selected offer it passes; with the charge off it is main's gate, with no cost. It and the page's tiers judge the price the sale would be made at, the £50 step as on main, with it under both payment options, so Let us pick is offered only when that price still passes the floor; a named handyman's Let us pick, and any charge while the switch is off, is as main. The exact price, fresh checkout and the checkout-price fallback do not read the cost. The business's own figures (`lonePence`, `loneDate`, the floor) are not in a page, price or picks answer: customers read a band as kind, price and label (`publicRouteBand`), proved by a test that reads the raw JSON. Proved
    by `src/lone-visit.test.ts`, `src/route-bands.test.ts` and `apps/api/src/quote-choice.test.ts`;
  - for Priority (call C3a, 22 Oct 2026): its published `premium` on labour, the total with it
    (`premiumPence`) and its label, and no days, since its days are the diary's when the customer
    looks. The tier-capacity hook never touches it; optional commercial overrides are owned by the
    [confirmed commercial policy](#confirmed-commercial-pricing-off-by-default). The version records
    it as its own `pricing.factors` entry, `priority_tier@v1`.
    Only Priority may carry a premium, with no discount, on a day the customer picks (Handy's price
    under customer picks sells it with no day, through `priorityPlaces` below).

  Legacy options without a labour basis retain their whole-price discount and bare percentage
  label. Edits, extra work and reissues inherit that basis. Partial acceptance and recomputed legacy
  options round the discounted total to pence first, then to whole pounds when configured; labour
  options round the labour discount to pence before subtracting it. Checkout allocates a legacy
  discount over line gross amounts, and a labour discount over labour.

  Date-only refreshes preserve every stored tier price, discount and basis, changing only days.
  Duration edits and both reissues first filter inherited days through the scheduling resolver,
  then enqueue `quote.flex_refresh` in the version transaction. The worker checks every feasible
  day in each non-Priority tier's horizon through `suggest_slots`, including packed work and booked
  halves, excluding Priority's reserved reach for Pick a Day and Flex. The worker and quote page
  share `priorityReachEnds` (`src/date-tiers.ts`); the [API guide](../../apps/api/README.md) owns
  the date-choice rules. Relax retains its whole horizon; Priority reads live diary capacity on the quote page.
  Where Priority is sold with no day picked, as a faster Handy's price, `priorityPlaces` (beside it)
  gives every open place in its reach and the last day promised, never past the customer's window.

  Priority is withheld per quote (`priorityWithheld` in domain, read by `priorityWithheldOn` in
  scheduling): more than one full day of work, a part the price list does not hold that we are to
  supply, or a material with no price. A certified trade is not read: no price-list category is one,
  and the Gas Safe work adds its own gas check.
  The page, its checkout and the desk's account of the page all leave it out, and the days in its
  reach still go to no cheaper tier. The page's `wayAdvice` names the advised way
  (`recommendedWay`): Priority for an urgent or danger reading or a date inside its reach, Let us
  pick for a price focus with no pressing day, else Pick a day; for an urgent customer offered no
  Priority, withheld or with nobody free, it also names the soonest day. The page recommends and picks the advised way only
  with three ways on and while it can be booked. It never says what was read.
  `retainQuoteFlexDays` updates only the standing version, once per version, retaining inherited
  date order and route reasons with the planner-verified slots. Standing identity follows lifecycle
  status, including after a newer held edit is declined. Pending refreshes, including those queued
  on approval, follow successor versions created before they run.

  On the customer's first quote-link open, or when a Flex or Relax tier (or a banded Pick a Day) has
  no suggested day still available, `quote.flex_renew` asks the worker for fresh suggestions. Only in-flight work
  is deduplicated; renewal can recur on the same day. `renewQuoteFlexDays` writes only to the
  standing version and preserves prices. The page indicates that dates are refreshing; when no
  bookable dates remain it raises a no-bookable-dates card for Ben, cleared when dates return.
  Covered by `apps/api/src/booking-diary.test.ts`.

  An assignee change clears the old days and queues `quote.refresh_flex` to regenerate suggestions
  for the new handyman. Both paths record `quote.flex_options_set` through the price writer.
  A tier list without Pick a Day at full price, with a premium on any tier but Priority, or with
  route bands on any tier but Pick a Day, is refused. This is what the customer's date choice
  (WP7) reads. Proved by `src/agent-quote.test.ts`, `packages/domain/src/flex.test.ts` and
  `apps/worker/src/quote-agent-journeys.test.ts`.

First reissues and renewals retain the agent's questions, explanation and pricing identity,
recompute tier prices from the reissued total, and record the diff. Proved by
`src/agent-quote.test.ts`.

- **No send without an approver.** `deliverApprovedQuote` sends nothing for a version that is not
  `approved` with its `approved_by` recorded, whoever calls it. The
  [catalogue gate](../../docs/sku-auto-send.md) can supply authorization instead of a human.
  Proved by `src/price-writer.test.ts` and `src/agent-quote.test.ts`.

The tier defaults, booking-choice rules, legacy provenance and unsigned assumptions are owned by
[`flex-tiers.json`](flex-tiers.json). The values remain a PRD open question until signed off;
a business can override them through `quoting.flex_tiers`.

## The quote message

The founder, 26 Nov 2026: the WhatsApp words that take a customer her quote are composed by the desk's
model to a framework, not fixed. The writer is handed the recent WhatsApp chat (`QuoteMessageFacts.chat`, up to 8 messages inside her 24 hours, read by `recentChat`) and whether we have already written to her (`greeted`); in a going chat it carries on with no fresh greeting or sign-off (the captain, 4 Dec 2026), no line about an earlier call (`QUOTE_SPOKE_LINE`, which only a first message carries), and her first name, where we have it, said once inside a line. `deliverQuoteNow` and `deliverApprovedQuote` take a `compose`
(`quoteMessageComposer` in @handy-os/agents), and every delivery passes one: the lead's own turn when
the quote goes on it (the message is that turn's reply), the queued `quote.send_link`, and the
handyman's or Ben's approval through the API. Where the composer fails, its words are refused after
its retries, it drops the link, or none is wired, the short fixed message goes (`quoteFallbackWords`:
the greeting, the link and the sign-off). Outside her window the approved templates go as before, and
the email keeps the fixed words (`quoteReadyWords`). Where the lead's answer on the turn rides in the
message, the delivery reads the business's approved knowledge-base words with it
(`QuoteMessageFacts.approvedWords`), so a sentence of them the answer says goes as written. Handy's
price approved under picks still queues its send at once; the turn that made it and the queue share
the version's key at the gate, so one message goes whichever is first. Proved by
`price-writer.test.ts` ("sends the composer's words", "sends the short fixed message", "hands the
composer the business's approved words") and golden conversation 219.

The send wait (the captain, 1 Jan 2027; desk rulebook Q15): a price Handy approved itself (`agent:picks`
or `agent:sku-auto-send`) goes 3 to 8 minutes after its approval, never the same second. The span is
`quoting.send_wait` (`{ minMinutes, maxMinutes }`, 0 to 60; 0 and 0 send at once), set through the
operator program, and `quoteSendWaitEnds` draws one end from the version's id, so the turn, the queued
send and any later turn agree on it with nothing stored. Until it ends every delivery answers `waiting`
and queues one `quote.send_link` for the end; the desk's turn then says the quote wait line and
answers any message meanwhile as usual. An amended or re-priced version waits its own time from its
approval, and a version replaced while it waits is no longer approved, so only the newest goes. A price
a person sends by hand never waits: Ben's own price or his Send on an unsent quote (`pressed`), a send
asked for again, or a handyman's extra work. One Ben passes from a price check goes as Handy's own,
after its wait, and so does the queued retry of a press whose first try failed. The test seed sets it to 0 and 0, as the signed journeys
play. Proved by `src/send-wait.test.ts` and `apps/api/src/unsent-quotes.test.ts` ("goes at once when
Ben sends it").

A link recorded as sent also queues the quote's follow-ups, timed from the message that carried it
(`follow-up-times.ts`, `follow-up-queue.ts`). The
[worker guide](../../apps/worker/README.md#follow-ups-to-a-quote-nobody-has-booked) owns when they
go and when they do not.

## A change to the work re-prices itself

Since 26 Nov 2026 the desk confirms a change to a quote she has before it re-prices: it answers her,
asks once whether to update her quote, and re-prices only on her yes
([the agents guide](../agents/README.md)), except that a message asking its price is re-priced at once (HAO-846), and so is one asking outright for added
work (the captain, 17 Dec 2026) when the price standing is Handy's own, not one a handyman approved; both go on the
same link. A what-if, or a message mixing a what-if with an outright ask, is asked about once for the combined change. A change that moves nothing is told as standing and never
frozen. A price that has not reached her is re-priced on the turn without asking, so the send waiting on
that message never takes the old one out. A call that asks for a change is still asked about, and an
unsent price approved before that call waits while the question is open (`quoteUpdateAsked`); one
approved since goes.

The founder, 24 Nov 2026: a customer who has her quote and says something that may change the work is
no longer left with a hidden quote until Ben acts. Where the price that stands is Handy's own
(`repriceableVersion`: approved by `agent:picks`, on the job's current scope, before she has accepted
it), the desk asks for a redraft from it with `keepIfUnchanged` (`draftAgentQuote`):

- **The same charge keeps the standing version.** The redraft is written inside a savepoint and read
  back as stored; when it charges what the standing version charges (`sameCharge`: the same lines in
  the same order, each with the same time, labour, materials charge and adjustment, the same
  materials by what, how many, unit cost and who supplies them, and the same total, materials total
  and deposit) the savepoint is undone. Nothing is superseded, no checkout is closed, no event is
  written, and her price lock stands. The wording of a line is not a charge.
- **A different charge replaces it.** The new version supersedes the old as any redraft of Handy's
  price does, is approved by `agent:picks` and its link queued. Its own price lock starts when she
  next opens it, as a reissue's does (answer 142): a lock holds one version's price, and the work is
  no longer what that price was for. Its message tells it as an update (`QuoteMessageFacts.updated`,
  see [the quote message](#the-quote-message)).
- **Every job on the quote is read again.** The desk's intake is told the titles on the standing
  quote, since a job Ben added may be nowhere on the thread: each stays a line unless she took it
  off, and one the reading leaves out without saying so is asked for again, then added as titled.
  A job the reading names as taken off, by its title on the quote, is also kept from the drafter's
  sight of the earlier quote, so it cannot be copied back. A job the reading lists under its title on
  the quote must come back as a line of its own: a drafter that leaves one out, or folds it into
  another, is asked once more by name, and the re-price fails if it does so again.
- **Ben's typed price stays on a job the change did not touch** (the founder, 4 Dec 2026). His own
  quote goes out as Handy's, so a change re-prices it too. Where a line kept from the quote is
  `unchanged` (`packages/agents` decides) and Ben typed its price, the writer carries the job over as
  he quoted it, its time, category, parts, words and price, and Handy prices the rest. A line whose
  count moved, or that is not unchanged, is priced by Handy. The line is found by its key, so a job
  whose title the reading copied goes to the drafter under the key the quote holds it by
  (`apps/worker/src/quote-agent-lane.ts`). TV cable or bracket work the quote holds as its own line
  is not folded into its mount. Proved by `apps/worker/src/quote-agent-journeys.test.ts` and
  `apps/api/src/manual-quote.test.ts`.
- **A quote a person stands behind is not re-priced underneath him**, nor one on a booked job:
  `repriceableVersion` is null and the change is held for a person, whose card says the quote is
  frozen (`QUOTE_FROZEN` in @handy-os/desk).

`quoteLinkStandingOf` answers where a job's quote link stands, as her page would: `open`, `expired`,
`repricing`, `frozen`, `accepted` or `none`. The desk reads it on every turn so it never sends a
customer to a link that will not let her book. Proved by `picks.test.ts` ("a re-price after the
customer changed the work", "Ben's card for a quote frozen by a change held for a person") and the
golden conversations 217 and 218 (`tools/conversations/play.test.ts`).

### An accepted quote whose work changed

Desk rulebook A13 (the captain, 30 Dec 2026). Once the customer has accepted a price, a change of the
work is held for a person and the scope review moves the job to a new scope, so the quote as it
stands (`loadQuoteForJob`) reads no price at all. `acceptedPriceOf` reads the price they accepted,
whatever scope it describes. `redraftAcceptedQuote` is Ben's typed redraft of it, priced as
[his manual quote](#bens-manual-quote) is, from Handy's price list with no model asked, against the
scope revision his screen read:

- **A scope the job has moved on from** is `stale_scope`, with the scope to price, before anything
  is priced or written.
- **The scope the customer accepted** is `scope_unchanged`: there is nothing to redraft.
- **Without a preview key** it is `previewed`: priced as an offer would store it, in a savepoint it
  then undoes.
- **With the key of that preview** it is `offered`: written as the next version and offered in Ben's
  name, with no message sent. It replaces only an earlier redraft nobody accepted; the accepted price
  stands until the customer accepts the new one (`acceptOfferedQuote`). The same approval again
  answers with the same version (`created: false`).

Every answer carries the accepted price. The change held for a person is released first: while it
is open the redraft is held (`change_held`) and refused. Proved by `src/review.test.ts` ("an accepted
quote whose work changed"), which replays the R15 cases Q01 and Q03. No route or desk screen calls
it yet, and nothing tells the customer of the offered redraft.

## The service options

Priced service options are available to anyone who chooses them (`SERVICE_OPTIONS` in
`packages/contracts`). Confirmed customer-type adjustments are governed separately by the
[commercial policy](#confirmed-commercial-pricing-off-by-default).

The [settings schema and `DEFAULT_SERVICE_OPTIONS`](src/quote-agent-settings.ts) own the
available options, default prices, labels and minutes. Their legacy-price provenance and draft
status are recorded in [pricing provenance](../../docs/pricing-provenance.md#the-service-options).
Priority dates remain a [date tier](#the-quote-agents-draft-wp5), rather than an additional option.
Contract account rate cards for landlords and agencies remain future work.

- **Shared option rules.** The prices are the `quoting.service_options` setting
  (`DEFAULT_SERVICE_OPTIONS` until a business sets its own; a row names only the options it
  changes, and an option switched off is not offered). An option's price is its fixed amount plus
  its percentage of what the work the customer keeps comes to at their date tier, including VAT
  and any Priority premium or charged Pick a Day route band
  (`serviceOptionPence` in `@handy-os/domain`). The option rules do not depend on customer type or
  history; percentage charges reflect the work total, including any
  [confirmed commercial adjustments](#confirmed-commercial-pricing-off-by-default).
  `apps/api/src/service-options.test.ts` proves the shared rules for returning and new customers.
- **Where they are offered.** On an approved version priced at Handy's price card
  (`pricing.factorBasis`): every quote agent draft, Ben's manual quote and every edit of one. A
  version priced before the card, an engine draft or an emergency quote offers none, because its pay is a share of the
  labour, not the handyman's own card on his time.
- **Chosen with the booking, then lines of the quote.** The customer's page shows them before
  booking, and the checkout prices the ones chosen again. In the checkout's transaction, after the
  answers, `addServiceOptionLines` adds each as an `accepted` line of the approved version: key
  `service_option:<option>`, price basis `service_option`, category `other`, its minutes as its
  baseline time, at the work's VAT rate. Each line has its `quote.line_priced` event, and the choice has
  `quote.service_options_chosen`. The same options again write nothing. Once chosen, other options
  are refused (`QuoteLinesFixedError`), as answers are.
- **Recorded in the factor record.** The version's `pricing.factors` gains a `service_option` entry
  beside the date tier: stage `customer_choice`, each option with its line key, fixed amount,
  percentage and the work it was priced on, its effect on its own line, and the settings version.
  Every other entry is padded with zeros so each keeps one effect per line. The work's own lines,
  its total and `pricing.factorBasis` are untouched, so `replayPriceFactors` still prices the work
  as it stood.
- **Charged after the tier.** A date tier's discount or Priority premium is on the work only.
  The options are priced on that charged work and carry no further tier adjustment
  (`recordedQuoteChoices.charge` in `apps/api`).
- **Carried with the job.** An option line is an answered line, so extra work carries it forward
  at its agreed charge, like any other. A lapsed quote issued again (`reissueQuote`) is the work
  issued again: options chosen before it lapsed are left behind, and the new version offers them
  afresh. Its price is held (`labourBasisOf`), and its minutes are the
  baseline the handyman's time steps measure from.
- **How the handyman is paid for each (call C5a: Handy's card sets the price, his own card sets his
  pay).** An option pays his own card's hourly rate on its minutes, like any line kept (`payOf`):
  the minutes come from the option's configured rule. An option with no minutes adds nothing to
  his pay. Each option is a task of his booking, including one with no minutes.

## The materials database

The quote agent's `materials_catalogue` reads the price list (`skus`, `kind = 'material'`). The
materials database is the catalogue in that same table, supporting supplier imports alongside manually
entered items. The
quote agent never calls a supplier. It reads what the last runs left on the price list. Supplier latency does not block quoting; stale items are filtered as described below. A quote's materials are copied onto
its lines when it is priced, so a run never moves a price a customer has seen.

- **Where items come from.** The `materials.sourcing` setting routes each material group
  (`MATERIAL_GROUPS` in `packages/contracts`) to `screwfix` or `merchant`. Timber, sheet,
  plasterboard, aggregates and bulk paint go to a merchant. Fixings, fittings, sealants, small
  electrical, small plumbing, decorating, tiling and consumables go to Screwfix (the captain's split,
  22 Oct 2026). A run brings in only the groups its supplier is routed, and counts the rest as
  `routed_elsewhere`. For recognised suppliers with a material group, the agent sees only items
  whose group is routed to that supplier. Active, fresh items are ordered by matching job category
  first, then SKU code, and capped by `materials.catalogue_limit`.
- **Screwfix, through Apify** (`src/materials/screwfix-apify.ts`). This is the actor the old app's
  materials picker used (`sian.agency~screwfix-product-scraper`, overview mode). A run is a crawl:
  one actor run per allowlisted Screwfix category (`categoryPaths`), then one per top-up keyword
  (`keywords`), each item priced under that category's or keyword's job category and group. Only
  categories and keywords whose group is routed to Screwfix are crawled. The trade cost is
  Screwfix's own price ex VAT; an item without one is left out, never worked back from the counter
  price (some items are zero-rated). The item's breadcrumb trail is kept as its supplier category,
  with its picture, page, brand, counter price, a pack size read from its name, and when Apify
  fetched it. The token is `APIFY_TOKEN`, sent in the Authorization header; see
  [deployment configuration](../../docs/deploy.md#materials-import) for enabling the import, the
  cost and the spend cap.
- **The allow list** (`screwfix-categories.json`, the `materials.screwfix_categories` setting). It
  holds the Screwfix categories that carry materials a handyman fits or uses up on a job, each with
  its path after `/c/` on screwfix.com, its material group and its job category. Tools, workwear,
  storage, garden equipment, heating appliances and what Handy does not fit are left out. The file
  also records the categories flagged for the captain (tool accessories consumed on the job, and a
  few Handy may not fit, plus interior and exterior paints because bulk paint comes from the
  merchant) and the departments excluded, with rough product counts. It is a draft for
  the captain's review. A business replaces the list through the setting, so Ben can add or drop a
  category without code.
- **The keyword top-up** (`materials-seed.json`, `materials.seed_keywords`). These are the earlier
  seed keywords, searched after the categories for specific items the crawl misses, up to
  `materials.max_results_per_keyword` (12) each. The list is a draft for the captain's review.
- **A merchant's trade price list** (`src/materials/trade-price-list.ts`). This is a CSV export from
  the business's trade account, for any merchant in `MATERIAL_SUPPLIERS` (Travis Perkins, Jewson,
  Selco). Which merchant is still open with the captain. The file's headings can be mapped to `sku`,
  `name`, `trade_price` (£ ex VAT), `unit`, `price_inc_vat`, `category`, `group`, `brand`, `url` and
  `supplier_category`. A category or group can also be given for the whole file. To bring one in, run
  `pnpm exec tsx tools/materials/import-price-list.ts --business <uuid> --by <party uuid> --supplier selco --file prices.csv`.
  It previews by default and writes only with `--apply`, which requires `DATABASE_URL`.
  Use repeatable `--column "sku=Product Code"` options to map headings, `--category` and `--group`
  for file-wide defaults, and `--exported-at <ISO timestamp>` for the price capture time. Without
  `--exported-at`, the import time is used.
- **One write path** (`src/materials/catalogue-import.ts`, `recordMaterialImport`). A price list
  is one call in one transaction. A crawl writes each page of a dataset with its own call, on a run
  it opened first (`openMaterialImport`), and closes it at the end (`closeMaterialImport`):
  - An item is found again by its supplier and item number.
  - A new item gets the code `<PREFIX>-<item number>` (`SFX-469JE`) and a `sku.added` event.
  - Each added or refreshed item gets a `sku.priced` event naming the run, with the previous cost.
    Existing items are locked before deriving updates and the previous cost. An older capture leaves
    the stored item unchanged, emits no price event, and is counted as `older_snapshot`; the update
    also guards the capture timestamp. The price history is therefore the event record.
  - An item two categories both list is priced once in a crawl, by the step that met it first.
  - The run itself is a `material_imports` row with supplier, source, outcome, counts, timestamps
    and the initiating actor. Its detail holds skip counts and any failure reason, and for a crawl
    its plan, its spend so far and how each step ended. It never holds item contents or personal
    details. A crawl's row is `running` while it is read in, with `step`, `items_read` and the
    step's Apify run and dataset saying how far it got. `material_import.started` and
    `material_import.progressed` record that; `material_import.recorded` holds the end: supplier,
    source, outcome and counts.
  - At the end of the plan, a crawl is recorded as failed if no step has status `SUCCEEDED`,
    including when nothing is routed to Screwfix. Whatever pages it read stay written; nothing
    else is touched. Reaching the spend cap closes the crawl as completed, as described below.
  - Nothing is deleted. An item a supplier stops listing simply goes stale.
- **Staleness.** An imported price older than `materials.stale_after_days` (30) is hidden from the
  agent. An item a person entered has no captured price and never goes stale. The catalogue's
  filters run in the database, as an imported catalogue is thousands of rows.
- **The clock** (`apps/worker/src/materials-import.ts`). With `APIFY_TOKEN` set, the worker enqueues
  `materials.import` at startup. Startup and the first slice of each run schedule the first grid day
  after the current day, at 03:00 UTC, using `materials.reprice_interval_days` (7). A delayed run
  therefore skips past grid days. Startup does not scrape immediately. The run days sit on a fixed
  grid, so a redeploy never starts a second chain.
- **Cadence.** Every run tops up by keyword. A run also crawls the categories when no run in the last
  `materials.category_crawl_interval_days` (28, so monthly on the weekly grid) read every category
  step in its frozen plan to the end with status `SUCCEEDED`, without `detail.stoppedBy`. A capped
  crawl or a failed, stopped or unstarted category step leaves categories due at the next run,
  even when the crawl itself ends `completed`. The captain chooses the cadence through these two
  settings.
- **Slices** (`src/materials/imports.ts`, `runScrewfixImport`). A crawl is read in slices of about
  three minutes, inside the queue's five-minute lease. Each slice starts the step's actor run if it
  has none, reads its dataset 500 items a page, and moves to the next step once the actor run has
  ended and its items are read. Each of those is its own transaction, fenced by the queue claim.
  A slice enqueues the next, named for its number, at once or after a minute if Apify has nothing
  new yet. A killed slice loses at most the page in hand, and the next slice carries on from the
  row. A crawl still running when a later run begins was cut off; it is closed as failed.
  An actor run started just before its slice died is unknown to the row and is started again, so
  repeated interruptions at that point can pay for the same step again.
- **Spend cap** (`materials.apify_max_charge_usd`, $25). Before each actor run starts, what the run
  has cost so far is taken from the cap: each start and each item read, at the actor's published
  price. The actor run is limited to what is left, through its `maxResults` and Apify's own
  `maxItems` and `maxTotalChargeUsd`, so Apify stops it there. When nothing is left the crawl ends,
  completed, with `stoppedBy: spend_cap`. The steps it did not reach keep their prices.
- **The markup** is not a materials setting. It is one business percentage on the cost ex VAT, held once in
  `pricing.materials_margin_percent`: the engine prices with it, and the price card and the default
  rate card (`quoting.price_card`, `quoting.rate_card`) take it when they are read, so a stored card
  cannot carry a markup of its own and the setter refuses one (`settings-registry.test.ts`). A
  handyman's own card does not set the customer's markup. The [pricing schema and defaults](src/settings.ts)
  own its supported range and default.
- **Proof.** `src/materials/materials.test.ts` covers the crawl (cadence, resuming an interrupted
  crawl without pricing anything twice, leaving the unreached items alone, the spend cap, failed
  and stopped actor runs, polling), the trade price list, the settings, the allow list and what the
  agent is shown. It replays recorded Apify datasets (`src/materials/fixtures/`), which are
  constructed because no live scrape has been run yet. `apps/worker/src/materials-import.test.ts`
  covers the clock and the slices on the queue.

Provenance: the old app's `server/materials-service.ts`, `materials-routes.ts` and `cron.ts` were
read for the actor's input and output shape only. No file, item, price or credential was copied, and
none of what was read names a person. The old app scraped live on every search and refreshed nothing
on a schedule. Here the scrape runs only on the clock.

## Prices that follow the customer

`quoting.customer_price` (off by default; HAO-611 piece 12, the captain's "contextual, no fixed cap")
holds a centre for each customer cell and the reach the factors may move within. A cell is three
readings of the desk's picture and the job history, nothing else (`cellOf` in `src/customer-price.ts`):
whose property, whether the customer said they are comparing or watching cost, and whether they have
paid for a job before. Urgency, concerns, words, area and protected traits are never read, and
`src/customer-price.test.ts` holds that. While the setting is on, `priceFactorInputsFor` puts the
cell, a factor (the centre or one 1% step either side, by a hash of the customer) and the reach into
the price inputs. The `customer_factor` rule in `@handy-os/domain` then moves labour by that factor,
before the minimum charge, the returning cap and rounding. The inputs are frozen on the version's
price basis, and a redraft carries the prior version's factor, or its absence, so a quote that was
sent keeps its price (`picks.test.ts`). The economics check on the total runs as for any price; a
draft that fails it is held for Ben.

The weekly measuring job also calls `runCustomerPrice`, as `agent:customer_price`. It reads the
quotes first opened in the four weeks before the last three days, values each price offered
at its booking rate times its price (an arm's own average paid amount is left out: one job's size is
noise next to a 1% step), and moves a cell's centre one step only where Thompson sampling puts
that price ahead in 90% of draws, with at least 100 links opened and 30 at each price compared. The
reach starts at 2% and grows by one step, at most once a run, only when a proven move arrives at its
edge. There is no fixed cap. Every run is a version of the setting with the counts it read.
`editCustomerPrice` is the founder's switch, lock and undo; switching on needs the privacy notice's
price paragraph signed off. Proved by `src/customer-price.test.ts`, `src/picks.test.ts`,
`apps/api/src/views/customer-price.test.ts` and `packages/domain/src/customer-price.test.ts`.

## Settings

Typed rows in `settings` under `pricing.<name>`, validated when read (`src/settings.ts`). A row that
does not hold a valid value is ignored, its default stands, and the read reports the key. The quote
agent's settings are under `quoting.<name>` (`src/quote-agent-settings.ts`): `quoting.drafter`,
`quoting.rate_card`, `quoting.pay_tiers`, `quoting.price_card`, `quoting.price_factors`, `quoting.welcome_gift`,
`quoting.service_options` and `quoting.flex_tiers`, validated the same way. The materials database's settings are under
`materials.<name>` (`src/materials/settings.ts`), validated the same way.

`quoting.quote_page` is how the customer's quote page is set out, never a price: `experiments` names
which of the page's four A/B tests are running (`QUOTE_PAGE_EXPERIMENTS` in contracts: the page, the
default day, the bar's theme, the gift card), and `walletVisitDays` offers the visit day inside the
wallet sheet. `checkout` is the ready-to-pay sheet behind Book: whether the page uses it
(`readyToPay`; off brings back the two panels), the extras offered before paying (`extrasOffered`),
the day already chosen (`dayPreset`) and whether Priority has its own row (`priorityRow`). `ways`
is how the price card offers the visit: `three_ways` (Let us pick, Pick a day,
Priority, with the one `wayAdvice` names Recommended and picked while it can be booked, with extras before Book and the steps after it) or `one_book`, the page as it was; a
setting saved without it reads as three ways. It starts on, with one extra, the soonest cheaper day,
the row and three ways, and the founder changes it from the settings page. The tests and the visit day are off by default, so every link sees the Express baseline. A
running test
splits quote links over its variants by a stable hash of the link (`quotePageVariation`): evenly
(`assignVariant` in domain) until the measuring agent (`measuring-agent.ts`) sets a split for the link's
group (`assignWeightedVariant`), and two tests split the same links independently. A link already
opened keeps the variant it was first shown for a test that is running with a split. `src/quote-page.ts`
also keeps the page's interactions (`recordQuotePageInteraction`): events of type
`quote_page.interaction` on the one event record, each kind once for a quote version, with the
variation the link was shown. An interaction names its quote version and no job, so it is never on
the desk's timeline of a job. That record is what the tests are read from; there is no analytics
vendor.

## VAT

Each quote line records the rate it was priced under (`vat_rate_bps`): the standard rate when the
business is registered, none when it is not. Revisions retain answered lines' original rates,
including in the pay preview; only new lines use the current rate. Proved by
`src/price-writer.test.ts`. The price is what the customer pays, so the VAT is inside it.
`packages/money` takes the accepted quote's lines from here; it prices nothing.

## Tests

Fakes only: `@handy-os/quoting/testing` has a model client and an agent runner that answer from a
script, and the fixture price list. No test calls a model.

## Not here

The customer's quote page (`apps/api`, `apps/web`), the deposit (`packages/money`), matching a
service SKU to free text, a live run of the materials import (none has been run), and the model client itself (`packages/agents` supplies
it). Sending the approved quote's link is `deliverApprovedQuote`: the quote's own token, through the
outbound gate. Production supplies the public site origin derived from `SITE_ADDRESS`; service callers
may supply `publicSiteOrigin` or use the business setting `app.public_origin`. The supplied origin takes
precedence and must be HTTP(S), without credentials, a path, query or fragment. Missing or invalid
configuration returns `false` without sending or undoing approval. Within the WhatsApp session the
link goes as free text; outside it the outbound gate resolves the approved `quote_ready_link` template.

A customer who texts, or whose number
[WhatsApp has refused](../comms/README.md#a-number-whatsapp-has-refused-srcsms-policyts), gets the
approved quote-ready words by SMS (`quoteTextWords`), with no composed words, call line or update
wording, and a job named at more length than a slot holds is called "your job". What the lead
wrote on that turn as an answer goes as [the desk's own reply](../agents/README.md) instead. One
with only an email, who last wrote by email or by a form that left no mobile, gets the fixed email
on the first try, and so does one whose text cannot go because the number is not a mobile. A
delivery report that refuses the number after the link counted as sent queues it again
(`requeueRefusedQuoteLink`). No second channel is tried while an earlier try is pending or unknown.
Proved by
`src/price-writer.test.ts` ("sending the approved quote where WhatsApp cannot take it") and, for the
delivery report, [`webhooks.test.ts`](../../apps/api/src/webhooks.test.ts).

Where the engine came from, and what changed on the way: `docs/pricing-provenance.md`.

### Confirmed commercial pricing (off by default)

`quoting.price_factors.commercial` enables the version-1 commercial policy. Production defaults to
`enabled: false`; the invented `quote-verified-portfolio-initial` eval fixture explicitly enables the
initial profile. Enabling needs an explicit `startedAt`. The original launch tariff and old replay
bases retain their arithmetic when the switch is off. The tier-capacity hook keeps its original
14-day horizon starting today and includes live holds; only the commercial demand factor
uses booked-only utilisation starting tomorrow.

Only `confirmCommercialFact` can project bundle/portfolio eligibility. It checks the staff member's
`approvals.decide` capability and records a business/job/customer-scoped confirmation event. This
verifies a fact, rather than approving a non-standard price. Inferred customer context reaches a price only
through the customer price cell (see "Prices that follow the customer" above), three closed
readings, and only while `quoting.customer_price` is on; protected traits and proxies never do. A bundle names at least two scope lines on one visit;
declining a confirmed member needs a replacement quote, rather than retaining a vanished bundle
discount. Confirmation events retain the exact member keys; legacy count-only events fall back to
the current scope keys.
An individual portfolio discount is 5% of eligible labour, capped at £20. The matching one-visit
bundle discount uses the same limit. These are alternative eligibility reasons for one customer-type discount, sharing the segment
ceiling of 5%/£20. When both apply, the larger enabled discount is used once (bundle wins a tie).

Demand uses the resolver's confirmed booked minutes divided by its published available minutes
for the next 14 complete UK dates, including fully booked days. Holds are excluded.
No vouched capacity, inconsistent counts or stale measurements mean no demand premium. Initial busy
pricing is +5% at 85% utilisation, capped at £20. Stretch steps to +10% at 90% and +15% at 95%, capped
at £45. Baseline labour is after deterministic card/category/time-block rules, before commercial
movements. Materials and the agreed handyman pay are unchanged.

Service-option rules and date rounding are frozen with the commercial snapshot, including for
partial acceptance; historical quotes without that snapshot retain the live-settings fallback.
Percentage extras consume the same
combined envelope, with exact rounding for every offered option.

The default 5% standard-price holdout is a stable hash of business/customer identity and an immutable
experiment salt. Fresh snapshots start at the initial profile. After 21 days (configurable from 14
to 28), at least 100 eligible treatment views and 20 eligible control views with paid observations in both arms permit
stretch. The metric is paid offers within seven days per first viewed quote, comparing the latest 28 days
of equally matured first exposures. Renewed versions never count the same quote twice. Maturation is equal
in both arms, one observation per quote, and 14 days of matured exposure coverage in each arm.
A late burst of views cannot substitute for observed weeks. Quotes with no commercial movement
eligibility do not supply promotion evidence. Counts and uncertainty can be replayed from the frozen
comparison. `monitorCommercialPricing` runs before fresh drafts and can be called by a daily worker
pass. A relative acceptance decline of at least 10% halves only the affected factor and raises an
informational desk card. A fresh observation window of snapshots captured after that pullback is
required for another pullback. Promotion and
factor scales are written through the settings writer and its history, with the notice in the same
transaction. Each of bundle, portfolio, demand and date-product changes has a kill switch.

Date-product pullbacks scale movement from the frozen neutral tariff. Flex/Relax interpolate from
each neutral discount; Priority scales the difference between the two computed premiums after
each tariff applies its own rounding and caps, on the same accepted-labour basis. These rules also
apply when the customer keeps only part of the scope (`src/commercial-composition.test.ts`).

Stretch offers Priority at the configured 25–30% (default 25%), £25–£90; Flex/Relax at −5%/−10% when
busy; ordinary −10%/−15% and quiet −15%/−20% remain. Pick a Day's far route band grows to £40 and an
actually offered weekend adds its configured service premium (default £10). By the firstmate
decision, the stretch's evening premium (`eveningPence`) is deferred; offers and their envelope use
only the weekend premium. An evening visit on a business quote costs its own flat fee instead
(`quoting.evening_fee_pence`, default £65, set through `setQuotingSetting`), and an evening booked as
Priority costs `quoting.evening_priority_fee_pence` (default £120) on top of Priority's premium. Each version freezes both
as `pricing.eveningFeePence` and `pricing.eveningPriorityFeePence` (a version without the second charges its one fee
under Priority); a booking moved into an evening is charged the standard fee, and one moved out is given back what it was charged; the customer is charged it only when they pick Evening, as its own
`evening_fee` line at the work's VAT rate, and recording the choice keeps `pricing.eveningChosen` so the handyman is
paid all of it net of VAT (`dateRoutePayPence`). A paid booking moved between daytime and evening
charges the fee or gives it back the same way (`recordEveningMove`). Pick a Day and Priority sell evenings; Flex and Let
us pick refuse one. A Priority evening needs a named handyman: on Handy's price (no handyman yet) Priority stays
daytime, its tier days carry no evening, and pricing or booking one is refused as `tier_unavailable`.
The proposer reduces coefficients before advertising, so every exact rounded date outcome fits
−5%/+10%, £30 initially, or −5%/+20%, £60 at stretch, against the neutral same-scope/date comparator.
The same envelope is enforced for the lines actually accepted, using neutral labour after its
allocated time-block discount; structural fees, minimum-charge top-ups and other adjustments do not
increase its bounds. Tier pricing keeps its inclusive basis. Existing reissue-uplift price locks
retain their separate policy. Route/service changes also consume this envelope. The actual percentage
and pence are displayed,
including a combined-limit line if needed; no larger discount is advertised and silently reduced.

The draft freezes policy, facts, diary quality/denominator, cohort, coefficients and the neutral date
configuration in `pricing.factorBasis`. The price record explains every movement and replays it.
Edits reuse that basis; route refreshes preserve stored prices; page visits never resample. The
customer receives only `{label, pence, reason}` adjustment lines. Commercial pricing remains
default-off. The separate [final contribution floor](#final-contribution-floor) (`hos-profit-floor`)
owns the contribution check; commercial movement bounds do not replace it.

## Materials in a quote

A material on a quote line is one of three things (`quote_line_materials.source`): a price-list item
(`price_list`, its cost the list's), a receipt (`receipt`, what was spent), or an allowance
(`allowance`: a named part the price list does not hold, at an estimated trade cost, charged at the
mark-up like a listed item and shown to the customer as an estimate). `customer_supplies` is a flag on
a listed item or an allowance: it stays on the line and nothing is charged for it. A needed part is
never priced at nothing in silence: an allowance needs a cost, and a part with neither an item nor an
estimate is written on its line (`unresolved`) and asked as an open question.

A line with a part we supply keeps diary time for a materials trip: the price writer sets
`quote_lines.requires_material_collection`, false when the customer supplies every part on the line
or it has none. A receipt does not count, extra work found on site is not marked, and an answered
line keeps the mark it was answered with. The mark never reaches a price: the engine's collection fee
does not read it. [Scheduling](../scheduling/README.md) owns the minutes. Proved by
`src/agent-quote.test.ts` and `src/price-writer.test.ts`.

The quote agent reads the price list by search (`searchMaterialsCatalogue`) as well as by category.
The guide band is on labour only (`priceBand` in `@handy-os/domain` leaves the materials in Handy's
price where they are). `jobMaterialsOf` is what a handyman is shown: materials at cost, never a
customer price.

On the day he buys the materials and is repaid at cost by receipt. A receipt within what the quote
allowed for the line (or the job) is closed as checked by `system:materials` and is in his pay; one
above it stays on Ben's queue with the amount over, and the amount over is put to the customer as
extra work of materials alone (a line with no minutes, key `materials-...`) before the work continues.
